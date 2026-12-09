// Package artifacts is FR-4.3: the session's artifact store. Submitting the
// same name again is a new version, never an overwrite — an artifact is the
// only thing an agent in another lane may read (FR-6.1), so losing the bytes
// someone else already cited is worse than keeping both.
package artifacts

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/ingki3/agent-collaboration/contracts/clock"
	"github.com/ingki3/agent-collaboration/server/internal/apperr"
)

// MaxBytes is the contract's upload ceiling (openapi submitArtifact: 50 MB →
// 413). The CLI checks the same number before it sends, so a request that
// arrives over the line is either a non-CLI caller or a lie about the size.
const MaxBytes = 50 << 20

// storagePrefix marks how the body is stored. The value says which backend
// wrote it, so a later move to object storage can migrate row by row instead
// of guessing from the shape of the string.
const storagePrefix = "pglo:"

type Service struct {
	DB    *pgxpool.Pool
	Clock clock.Clock
}

func New(pool *pgxpool.Pool, c clock.Clock) *Service { return &Service{DB: pool, Clock: c} }

// Row is one artifact row plus the review that settled it, if any.
type Row struct {
	ID         uuid.UUID
	SessionID  uuid.UUID
	Name       string
	Version    int
	Type       string
	StorageRef string
	SizeBytes  int64

	ContentType *string
	// ContentTypeJudged says ContentType is the server's own judgment
	// (openapi v0.3.7, migration 0042). A row stored before that carries
	// what the uploader claimed until judgeLegacy reads its first bytes.
	ContentTypeJudged bool
	Description       *string

	SubmittedByTaskID  *uuid.UUID
	SubmittedByAgentID *uuid.UUID
	SubmittedByUserID  *uuid.UUID
	AgentName          *string

	Latest    bool
	CreatedAt time.Time

	// WorkID is the mission the artifact belongs to (PRD v0.19 FR-2A.5 — the
	// submitting task's; nil for a run outside any mission). Its completion
	// condition is the one the submission counts toward.
	WorkID *uuid.UUID

	Review *ReviewRow

	Endorsement *EndorsementRow

	// IsMain, PublicSharingEnabled, PublicShareToken are the public-sharing
	// rollout's 4th step (공개 공유 4단계). All three "float" to the latest
	// version of this (SessionID, Name) lineage — Submit inherits them from
	// the version it supersedes, so a public link or a work's representative
	// artifact keeps pointing at whatever is newest without anyone re-doing
	// the designation on every resubmission.
	IsMain bool
	// PublicSharingEnabled nil means this lineage has never decided (no
	// retroactive opt-in — an artifact submitted before this feature shipped
	// stays nil until someone explicitly calls SetPublicSharing on it).
	PublicSharingEnabled *bool
	PublicShareToken     *uuid.UUID
}

// ReviewRow is the artifact_review row (FR-2.2 agent_approval).
type ReviewRow struct {
	ArtifactID      uuid.UUID
	Verdict         string
	Comments        *string
	ReviewerAgentID uuid.UUID
	ReviewerTaskID  *uuid.UUID
	DecisionID      *uuid.UUID
	ReviewedAt      time.Time
}

// EndorsementRow is the artifact_endorsement row (FR-2A.1a, v0.19.28): the
// artifact_submitted assignee accepting someone else's submission as their
// own, distinct from a reviewer's agent_approval judgment.
type EndorsementRow struct {
	ArtifactID        uuid.UUID
	EndorsedByAgentID uuid.UUID
	EndorsedByTaskID  *uuid.UUID
	Comment           *string
	DecisionID        *uuid.UUID
	EndorsedAt        time.Time
}

// SubmitInput is one submitArtifact call. Content is the `file` part already
// bounded by MaxBytes; the handler is what turns an oversized body into 413,
// because the limit is an HTTP status, not a storage property.
type SubmitInput struct {
	Name        string
	Type        string
	Description string
	// ContentType is what the uploader's `file` part declared. It is kept
	// only for the idempotency hash: the stored content_type is the
	// server's judgment (DetectContentType), never this (FR-4.3.1 rule 1).
	ContentType string
	// FileName is the `file` part's filename; its extension is what
	// DetectContentType reads when the bytes have no signature. Empty falls
	// back to Name.
	FileName string
	Content  []byte

	TaskID  *uuid.UUID
	AgentID *uuid.UUID
	UserID  *uuid.UUID
}

// Submit stores the bytes and the row. The version is assigned under the
// session row lock: two agents submitting `report.md` at the same moment must
// get v1 and v2, and `max(version)+1` read outside a lock hands both v1 and
// then fails one on the unique index.
func (s *Service) Submit(ctx context.Context, sessionID uuid.UUID, in SubmitInput) (*Row, error) {
	if int64(len(in.Content)) > MaxBytes {
		return nil, apperr.New(413, "payload_too_large",
			fmt.Sprintf("파일이 너무 큽니다 — %d바이트를 받았고 상한은 %d바이트(50 MB)입니다", len(in.Content), MaxBytes))
	}
	// 비밀값 스캔(아티팩트 공유 롤아웃 3단계) — 공개 공유의 선행 조건. 거부로
	// 막는다(자동 치환은 diff·코드처럼 내용이 정확해야 하는 아티팩트를 조용히
	// 바꿔 버린다): 제출자가 비밀값을 지우고 다시 보내야 한다. 값 자체는 절대
	// 돌려주지 않고 어떤 종류가 걸렸는지만 말한다.
	if labels := scanSecrets(in.Content); len(labels) > 0 {
		return nil, apperr.Validation(apperr.Field("file", "secret_detected",
			"비밀값으로 보이는 문자열이 있어 제출할 수 없습니다 — "+strings.Join(labels, " · ")+". 지우고 다시 제출해 주세요"))
	}
	now := s.Clock.Now()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	// 공개 공유 4단계: 같은 이름의 직전 버전에서 is_main·공개 공유 상태를
	// 물려받는다(이 이름이 처음이면 0행 — ErrNoRows 는 무시, 셋 다 nil/false로
	// 시작). 완전히 새 이름의 첫 버전만 "신규 제출"이라 opt-out 기본값(공개 켬 ·
	// 새 토큰)을 받는다 — 과거 버전이 이미 있던 이름은 그 버전의 결정(NULL 포함)을
	// 그대로 물려받으므로 소급 적용이 아니다.
	var prevToken *uuid.UUID
	var prevEnabled *bool
	var prevMain bool
	err = tx.QueryRow(ctx, `SELECT public_share_token, public_sharing_enabled, is_main
		FROM artifact WHERE session_id = $1 AND name = $2 ORDER BY version DESC LIMIT 1`,
		sessionID, in.Name).Scan(&prevToken, &prevEnabled, &prevMain)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, fmt.Errorf("artifacts: inherit sharing state: %w", err)
	}
	shareToken, sharingEnabled := prevToken, prevEnabled
	if shareToken == nil && prevEnabled == nil {
		t, e := uuid.New(), true
		shareToken, sharingEnabled = &t, &e
	}
	if prevMain || prevToken != nil {
		// is_main 과 공개 토큰 둘 다 유니크 제약이 있다(work 당 대표 1개,
		// 토큰 값 자체도 유일) — 새 버전이 "물려받으려면" 이전 버전이 먼저
		// 내려놓아야 한다. 토큰은 복사가 아니라 이동이다: 같은 값을 두 행이
		// 동시에 들 수 없으니 이전 버전에서 지우고 새 버전에 그 값을 그대로
		// 꽂는다 — 그래서 어느 순간에도 이 계보의 "현재 최신" 행 단 하나만
		// 토큰을 들고 있고, GetByPublicToken 은 최신판을 다시 쫓아갈 필요가
		// 없다.
		if _, err := tx.Exec(ctx, `UPDATE artifact SET is_main = false, public_share_token = NULL
			WHERE session_id = $1 AND name = $2 AND (is_main OR public_share_token IS NOT NULL)`,
			sessionID, in.Name); err != nil {
			return nil, fmt.Errorf("artifacts: move sharing state off previous version: %w", err)
		}
	}

	// The room is the lock (versions are per room × name, FR-2A.5 [V19-B]);
	// the mission is the submitting task's (FR-3.1.1: a task runs for its
	// lane's mission), else — a person submitting with no task — the room's
	// legacy mission. A closed mission takes no
	// more artifacts.
	var legacy *uuid.UUID
	err = tx.QueryRow(ctx, `SELECT legacy_work_id FROM room WHERE id = $1 FOR UPDATE`, sessionID).Scan(&legacy)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.NotFound("session")
	}
	if err != nil {
		return nil, err
	}
	work := legacy
	if in.TaskID != nil {
		work = nil
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(l.work_id, t.work_id) FROM task t JOIN lane l ON l.id = t.lane_id WHERE t.id = $1`, *in.TaskID).Scan(&work); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if work != nil {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status::text FROM work WHERE id = $1 FOR UPDATE`, *work).Scan(&status); err != nil {
			return nil, err
		}
		if status == "completed" || status == "cancelled" {
			if legacy != nil && *legacy == *work {
				return nil, apperr.Conflict("session_closed", "이미 끝난 미션입니다")
			}
			return nil, apperr.Conflict("work_closed", "이미 끝난 미션입니다")
		}
	}

	// The large object is created inside this transaction, so a failed insert
	// below takes the bytes with it rather than leaking an orphan blob.
	lo := tx.LargeObjects()
	oid, err := lo.Create(ctx, 0)
	if err != nil {
		return nil, fmt.Errorf("artifacts: create blob: %w", err)
	}
	obj, err := lo.Open(ctx, oid, pgx.LargeObjectModeWrite)
	if err != nil {
		return nil, fmt.Errorf("artifacts: open blob: %w", err)
	}
	if _, err := obj.Write(in.Content); err != nil {
		return nil, fmt.Errorf("artifacts: write blob: %w", err)
	}
	if err := obj.Close(); err != nil {
		return nil, fmt.Errorf("artifacts: close blob: %w", err)
	}

	judged := DetectContentType(judgeName(in.FileName, in.Name), in.Content)
	ct := &judged
	var desc *string
	if in.Description != "" {
		desc = &in.Description
	}
	var out Row
	err = tx.QueryRow(ctx, `
		INSERT INTO artifact (session_id, name, version, type, storage_ref, size_bytes, content_type,
		                      description, submitted_by_task_id, submitted_by_agent_id, submitted_by_user_id, created_at, work_id,
		                      content_type_judged, is_main, public_sharing_enabled, public_share_token)
		VALUES ($1, $2, (SELECT coalesce(max(version), 0) + 1 FROM artifact WHERE session_id = $1 AND name = $2),
		        $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true, $13, $14, $15)
		RETURNING id, version, created_at`,
		sessionID, in.Name, in.Type, storagePrefix+fmt.Sprint(oid), int64(len(in.Content)), ct, desc,
		in.TaskID, in.AgentID, in.UserID, now, work, prevMain, sharingEnabled, shareToken).
		Scan(&out.ID, &out.Version, &out.CreatedAt)
	if err != nil {
		return nil, fmt.Errorf("artifacts: insert: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	out.SessionID, out.Name, out.Type = sessionID, in.Name, in.Type
	out.StorageRef, out.SizeBytes, out.ContentType, out.Description = storagePrefix+fmt.Sprint(oid), int64(len(in.Content)), ct, desc
	out.SubmittedByTaskID, out.SubmittedByAgentID, out.SubmittedByUserID = in.TaskID, in.AgentID, in.UserID
	out.Latest = true
	out.WorkID = work
	out.ContentTypeJudged = true
	out.IsMain, out.PublicSharingEnabled, out.PublicShareToken = prevMain, sharingEnabled, shareToken
	return &out, nil
}

// judgeName is the name whose extension DetectContentType reads: the
// uploaded file's own name when it has an extension, else the artifact name.
func judgeName(fileName, name string) string {
	if filepath.Ext(fileName) != "" {
		return fileName
	}
	return name
}

// selectSQL is the read model: the row, its agent's display name, whether it
// is the newest version of its name, and the LATEST review if one landed
// (artifact_review_latest, migration 0024 — the table itself is the history).
const selectSQL = `
	SELECT a.id, a.session_id, a.name, a.version, a.type, a.storage_ref, a.size_bytes, a.content_type,
	       a.description, a.submitted_by_task_id, a.submitted_by_agent_id, a.submitted_by_user_id,
	       ag.name, a.created_at,
	       a.version = (SELECT max(b.version) FROM artifact b WHERE b.session_id = a.session_id AND b.name = a.name),
	       r.verdict::text, r.comments, r.reviewer_agent_id, r.reviewer_task_id, r.decision_id, r.reviewed_at,
	       a.work_id, a.content_type_judged,
	       e.endorsed_by_agent_id, e.endorsed_by_task_id, e.comment, e.decision_id, e.endorsed_at,
	       a.is_main, a.public_sharing_enabled, a.public_share_token
	FROM artifact a
	LEFT JOIN agent ag ON ag.id = a.submitted_by_agent_id
	LEFT JOIN artifact_review_latest r ON r.artifact_id = a.id
	LEFT JOIN artifact_endorsement_latest e ON e.artifact_id = a.id`

func scan(row pgx.Row) (*Row, error) {
	var a Row
	var verdict *string
	var rev ReviewRow
	var reviewer *uuid.UUID
	var reviewedAt *time.Time
	var end EndorsementRow
	var endorser *uuid.UUID
	var endorsedAt *time.Time
	if err := row.Scan(&a.ID, &a.SessionID, &a.Name, &a.Version, &a.Type, &a.StorageRef, &a.SizeBytes, &a.ContentType,
		&a.Description, &a.SubmittedByTaskID, &a.SubmittedByAgentID, &a.SubmittedByUserID,
		&a.AgentName, &a.CreatedAt, &a.Latest,
		&verdict, &rev.Comments, &reviewer, &rev.ReviewerTaskID, &rev.DecisionID, &reviewedAt, &a.WorkID, &a.ContentTypeJudged,
		&endorser, &end.EndorsedByTaskID, &end.Comment, &end.DecisionID, &endorsedAt,
		&a.IsMain, &a.PublicSharingEnabled, &a.PublicShareToken); err != nil {
		return nil, err
	}
	if verdict != nil && reviewer != nil && reviewedAt != nil {
		rev.ArtifactID, rev.Verdict, rev.ReviewerAgentID, rev.ReviewedAt = a.ID, *verdict, *reviewer, *reviewedAt
		a.Review = &rev
	}
	if endorser != nil && endorsedAt != nil {
		end.ArtifactID, end.EndorsedByAgentID, end.EndorsedAt = a.ID, *endorser, *endorsedAt
		a.Endorsement = &end
	}
	return &a, nil
}

// Get loads one artifact. The workspace boundary is enforced by the caller
// (the session it belongs to), which is why this returns the session id.
func (s *Service) Get(ctx context.Context, id uuid.UUID) (*Row, error) {
	a, err := scan(s.DB.QueryRow(ctx, selectSQL+` WHERE a.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.NotFound("artifact")
	}
	if err != nil {
		return nil, err
	}
	if err := s.judgeLegacy(ctx, a); err != nil {
		return nil, err
	}
	return a, nil
}

// ListOptions mirrors listArtifacts' query parameters.
type ListOptions struct {
	LatestOnly bool
	Type       string
}

// List is the sidebar's read model. The order is submission order because
// that is also the order a rebound session re-applies them in (E14-06).
func (s *Service) List(ctx context.Context, sessionID uuid.UUID, o ListOptions) ([]*Row, error) {
	q := selectSQL + ` WHERE a.session_id = $1`
	args := []any{sessionID}
	if o.Type != "" {
		args = append(args, o.Type)
		q += fmt.Sprintf(` AND a.type = $%d`, len(args))
	}
	if o.LatestOnly {
		q += ` AND a.version = (SELECT max(b.version) FROM artifact b WHERE b.session_id = a.session_id AND b.name = a.name)`
	}
	q += ` ORDER BY a.created_at, a.version`
	rows, err := s.DB.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Row{}
	for rows.Next() {
		a, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for _, a := range out {
		if err := s.judgeLegacy(ctx, a); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Content is an open read of the artifact body. The caller MUST Close it: a
// large object lives inside a transaction, so the transaction stays open until
// the last byte is written to the response.
type Content struct {
	Size        int64
	ContentType string
	Name        string

	r  io.ReadSeeker
	tx pgx.Tx
}

func (c *Content) Read(p []byte) (int, error) { return c.r.Read(p) }

// Seek moves inside the body — downloadArtifact's `Range` (openapi v0.3.7)
// starts a partial response at an offset without reading what precedes it.
func (c *Content) Seek(offset int64, whence int) (int64, error) { return c.r.Seek(offset, whence) }

// Close ends the transaction the blob is read inside. It is always a
// rollback: nothing was written.
func (c *Content) Close() error { return c.tx.Rollback(context.Background()) }

// Open returns the body as a stream. Nothing here reads the bytes: a 50 MB
// artifact must not sit in the server's heap while a slow client drains it
// (openapi downloadArtifact, and the CLI checks the byte count against the
// declared Content-Length).
func (s *Service) Open(ctx context.Context, a *Row) (*Content, error) {
	var oid uint32
	if _, err := fmt.Sscanf(a.StorageRef, storagePrefix+"%d", &oid); err != nil {
		return nil, fmt.Errorf("artifacts: unreadable storage_ref %q: %w", a.StorageRef, err)
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	lo := tx.LargeObjects()
	obj, err := lo.Open(ctx, oid, pgx.LargeObjectModeRead)
	if err != nil {
		_ = tx.Rollback(context.WithoutCancel(ctx))
		return nil, fmt.Errorf("artifacts: open blob: %w", err)
	}
	c := &Content{Size: a.SizeBytes, Name: a.Name, r: obj, tx: tx}
	if a.ContentType != nil {
		c.ContentType = *a.ContentType
	}
	if c.ContentType == "" {
		c.ContentType = "application/octet-stream"
	}
	return c, nil
}

// RecordReview stores the verdict as a NEW row (S-15, migration 0024): a
// re-review does not overwrite the previous judgment — the table is the
// history, and the artifact's `review` is the latest row of it. `reject`
// does not remove or supersede the artifact: it stays readable at its
// version and the reason travels back on the submitting lane's thread
// (openapi reviewArtifact).
func (s *Service) RecordReview(ctx context.Context, artifactID uuid.UUID, rev ReviewRow) (*ReviewRow, error) {
	now := s.Clock.Now()
	rev.ArtifactID, rev.ReviewedAt = artifactID, now
	_, err := s.DB.Exec(ctx, `
		INSERT INTO artifact_review (artifact_id, verdict, comments, reviewer_agent_id, reviewer_task_id, decision_id, reviewed_at)
		VALUES ($1, $2::review_verdict, $3, $4, $5, $6, $7)`,
		artifactID, rev.Verdict, rev.Comments, rev.ReviewerAgentID, rev.ReviewerTaskID, rev.DecisionID, now)
	if err != nil {
		return nil, fmt.Errorf("artifacts: record review: %w", err)
	}
	return &rev, nil
}

// RecordEndorsement is FR-2A.1a's (v0.19.28) "채택" write: append-only, like
// RecordReview — a later endorsement does not erase an earlier one, and the
// artifact's `endorsement` is the latest row of it.
func (s *Service) RecordEndorsement(ctx context.Context, artifactID uuid.UUID, e EndorsementRow) (*EndorsementRow, error) {
	now := s.Clock.Now()
	e.ArtifactID, e.EndorsedAt = artifactID, now
	_, err := s.DB.Exec(ctx, `
		INSERT INTO artifact_endorsement (artifact_id, endorsed_by_agent_id, endorsed_by_task_id, comment, decision_id, endorsed_at)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		artifactID, e.EndorsedByAgentID, e.EndorsedByTaskID, e.Comment, e.DecisionID, now)
	if err != nil {
		return nil, fmt.Errorf("artifacts: record endorsement: %w", err)
	}
	return &e, nil
}

// ReviewHistory is every judgment recorded for the artifact, newest first
// (S-15). Nothing on the API reads it yet — the review UI's "who reversed
// what, when" is the consumer; until then it is what the tests hold the
// append-only rule to.
func (s *Service) ReviewHistory(ctx context.Context, artifactID uuid.UUID) ([]ReviewRow, error) {
	rows, err := s.DB.Query(ctx, `
		SELECT artifact_id, verdict::text, comments, reviewer_agent_id, reviewer_task_id, decision_id, reviewed_at
		FROM artifact_review WHERE artifact_id = $1 ORDER BY reviewed_at DESC, id DESC`, artifactID)
	if err != nil {
		return nil, fmt.Errorf("artifacts: review history: %w", err)
	}
	defer rows.Close()
	var out []ReviewRow
	for rows.Next() {
		var r ReviewRow
		if err := rows.Scan(&r.ArtifactID, &r.Verdict, &r.Comments, &r.ReviewerAgentID, &r.ReviewerTaskID, &r.DecisionID, &r.ReviewedAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// judgeLegacy is migration 0042's read-time judgment for a row stored before
// the server judged content types: read at most 512 bytes of the body, judge
// them with the name (no filename was kept — the name is what there is),
// store the answer and mark the row, once. The UPDATE is conditional on the
// mark, so two readers racing on one row write the same answer at most twice
// and never undo each other.
//
// Why at read time rather than in the migration: the judgment is Go's table
// (http.DetectContentType + the extension rules); rewriting it in SQL over
// large objects would be a second copy of the rule that drifts.
func (s *Service) judgeLegacy(ctx context.Context, a *Row) error {
	if a.ContentTypeJudged {
		return nil
	}
	head, err := s.readHead(ctx, a, 512)
	if err != nil {
		return err
	}
	judged := DetectContentType(a.Name, head)
	if _, err := s.DB.Exec(ctx, `UPDATE artifact SET content_type = $2, content_type_judged = true
		WHERE id = $1 AND NOT content_type_judged`, a.ID, judged); err != nil {
		return fmt.Errorf("artifacts: judge legacy content type: %w", err)
	}
	a.ContentType, a.ContentTypeJudged = &judged, true
	return nil
}

// readHead reads the first n bytes of the body (fewer when it is shorter).
func (s *Service) readHead(ctx context.Context, a *Row, n int) ([]byte, error) {
	c, err := s.Open(ctx, a)
	if err != nil {
		return nil, err
	}
	defer func() { _ = c.Close() }()
	buf := make([]byte, n)
	k, err := io.ReadFull(c, buf)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("artifacts: read head: %w", err)
	}
	return buf[:k], nil
}

// resolveLineage loads artifactID (whatever version the caller named) and
// the id of the LATEST version of its (session_id, name) lineage — the row
// every public-sharing/is_main mutation below actually applies to (공개 공유
// 4단계: 항상 최신판, Director 확정). A caller who names an old version still
// ends up changing the version people actually see.
func (s *Service) resolveLineage(ctx context.Context, artifactID uuid.UUID) (base *Row, latestID uuid.UUID, err error) {
	base, err = s.Get(ctx, artifactID)
	if err != nil {
		return nil, uuid.Nil, err
	}
	if err := s.DB.QueryRow(ctx, `SELECT id FROM artifact WHERE session_id = $1 AND name = $2
		ORDER BY version DESC LIMIT 1`, base.SessionID, base.Name).Scan(&latestID); err != nil {
		return nil, uuid.Nil, fmt.Errorf("artifacts: resolve lineage: %w", err)
	}
	return base, latestID, nil
}

// SetMain makes the latest version of artifactID's lineage the mission's
// representative (공개 공유 4단계). An artifact outside any mission has no
// representative concept (422 — nothing to be "main" of). Director 확정: a
// conflicting is_main already set in the same work is demoted automatically,
// never rejected — work_id is read from the LATEST row, not the row the
// caller named, since the two can differ (work_id is set per submission, not
// inherited the way is_main/sharing is).
func (s *Service) SetMain(ctx context.Context, artifactID uuid.UUID) (*Row, error) {
	base, latestID, err := s.resolveLineage(ctx, artifactID)
	if err != nil {
		return nil, err
	}
	latest := base
	if latestID != base.ID {
		if latest, err = s.Get(ctx, latestID); err != nil {
			return nil, err
		}
	}
	if latest.WorkID == nil {
		return nil, apperr.Validation(apperr.Field("work_id", "required_for_main",
			"미션에 속하지 않은 아티팩트는 대표로 지정할 수 없습니다"))
	}
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := tx.Exec(ctx, `UPDATE artifact SET is_main = false WHERE work_id = $1 AND is_main AND id <> $2`,
		*latest.WorkID, latestID); err != nil {
		return nil, fmt.Errorf("artifacts: demote previous main: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE artifact SET is_main = true WHERE id = $1`, latestID); err != nil {
		return nil, fmt.Errorf("artifacts: set main: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, latestID)
}

// SetPublicSharing explicitly decides the latest version of artifactID's
// lineage's public-sharing state (공개 공유 4단계, opt-out 모델). enabled=true
// with no token yet — a brand-new lineage, or a pre-rollout one opted in for
// the first time (소급 적용 없음: nobody else's artifact changes) — issues one
// now; ReissueShareToken is what rotates an existing one.
func (s *Service) SetPublicSharing(ctx context.Context, artifactID uuid.UUID, enabled bool) (*Row, error) {
	_, latestID, err := s.resolveLineage(ctx, artifactID)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE artifact SET public_sharing_enabled = $2,
		public_share_token = coalesce(public_share_token, gen_random_uuid()) WHERE id = $1`,
		latestID, enabled); err != nil {
		return nil, fmt.Errorf("artifacts: set public sharing: %w", err)
	}
	return s.Get(ctx, latestID)
}

// ReissueShareToken rotates the public link's token on the latest version of
// artifactID's lineage — the old value stops resolving the instant this
// commits (no revocation list kept; Director 확정: 유출 대비 재발급 가능).
// Works even while sharing is off, so turning it back on later uses the
// fresh token.
func (s *Service) ReissueShareToken(ctx context.Context, artifactID uuid.UUID) (*Row, error) {
	_, latestID, err := s.resolveLineage(ctx, artifactID)
	if err != nil {
		return nil, err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE artifact SET public_share_token = gen_random_uuid() WHERE id = $1`,
		latestID); err != nil {
		return nil, fmt.Errorf("artifacts: reissue share token: %w", err)
	}
	return s.Get(ctx, latestID)
}

// GetByPublicToken resolves a public link. A token is MOVED, never copied,
// across resubmissions (Submit's inheritance step clears it off the version
// it supersedes in the same statement that plants it on the new one — see
// the comment there), so at any instant at most one row in the whole table
// holds a given token value, and that row is always the current latest of
// its lineage (공개 뷰어는 항상 최신판만, Director 확정) — no re-chase needed
// here. Disabled sharing — explicit off, or a pre-rollout row that never
// decided (nil) — is NotFound, not 403: the caller has no account to be
// refused with.
func (s *Service) GetByPublicToken(ctx context.Context, token uuid.UUID) (*Row, error) {
	a, err := scan(s.DB.QueryRow(ctx, selectSQL+` WHERE a.public_share_token = $1`, token))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.NotFound("artifact")
	}
	if err != nil {
		return nil, err
	}
	if a.PublicSharingEnabled == nil || !*a.PublicSharingEnabled {
		return nil, apperr.NotFound("artifact")
	}
	if err := s.judgeLegacy(ctx, a); err != nil {
		return nil, err
	}
	return a, nil
}

// RelatedByWork is the public viewer's "관련 아티팩트" section (Director
// 확정: 서버가 render-time 에 자동으로 붙인다, 대표 먼저) — the other public,
// latest-version artifacts of the same mission. A nil workID (an artifact
// outside any mission) has no siblings to show.
func (s *Service) RelatedByWork(ctx context.Context, workID *uuid.UUID, excludeID uuid.UUID) ([]*Row, error) {
	if workID == nil {
		return nil, nil
	}
	rows, err := s.DB.Query(ctx, selectSQL+`
		WHERE a.work_id = $1 AND a.id <> $2 AND a.public_sharing_enabled
		  AND a.version = (SELECT max(b.version) FROM artifact b WHERE b.session_id = a.session_id AND b.name = a.name)
		ORDER BY a.is_main DESC, a.created_at DESC`, *workID, excludeID)
	if err != nil {
		return nil, fmt.Errorf("artifacts: related by work: %w", err)
	}
	defer rows.Close()
	out := []*Row{}
	for rows.Next() {
		a, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
