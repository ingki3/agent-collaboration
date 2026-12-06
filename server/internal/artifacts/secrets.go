package artifacts

import (
	"regexp"
	"unicode/utf8"
)

// secretPattern is one high-confidence, low-false-positive pattern. Label is
// a screens-language name for what matched — never the matched value itself
// (scanSecrets never echoes a value back to the submitter).
type secretPattern struct {
	Label string
	Re    *regexp.Regexp
}

// secretPatterns is deliberately a short, high-confidence list, not an
// exhaustive scanner: it catches the well-known shapes a real leak takes
// (cloud keys, private-key blocks, VCS/chat tokens, bearer/JWT, assignment
// of a password-like name to a long value, credentials embedded in a
// connection string) rather than chasing every possible secret format.
var secretPatterns = []secretPattern{
	{"클라우드 접근 키", regexp.MustCompile(`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`)},
	{"클라우드 접근 키", regexp.MustCompile(`\bAIza[0-9A-Za-z\-_]{35}\b`)},
	{"개인키 블록", regexp.MustCompile(`-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----`)},
	{"저장소 접근 토큰", regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{36,}\b`)},
	{"저장소 접근 토큰", regexp.MustCompile(`\bgithub_pat_[A-Za-z0-9_]{22,}\b`)},
	{"메신저 연동 토큰", regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`)},
	{"인증 토큰", regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b`)},
	{"비밀값 대입", regexp.MustCompile(`(?i)\b(api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|passwd)\b\s*[:=]\s*['"]?[A-Za-z0-9/+_\-]{12,}['"]?`)},
	{"접속 주소 속 비밀번호", regexp.MustCompile(`[a-zA-Z][a-zA-Z0-9+.\-]*://[^\s:/@]+:[^\s@/]{6,}@`)},
}

// scanSecrets looks for secret-shaped substrings in text content and returns
// the deduplicated, screens-language labels of what matched (empty when
// nothing matched). Non-UTF-8 content (images, archives, other binaries) is
// not scanned — see artifact-discovery-sharing-design §Step 3 for why the
// scope stops at decodable text: a byte-level scan of arbitrary binary data
// trades a large false-positive/performance cost for a threat (secrets
// embedded in a compiled binary or image) this pass does not target.
func scanSecrets(content []byte) []string {
	if !utf8.Valid(content) {
		return nil
	}
	seen := make(map[string]bool)
	var labels []string
	for _, p := range secretPatterns {
		if p.Re.Match(content) && !seen[p.Label] {
			seen[p.Label] = true
			labels = append(labels, p.Label)
		}
	}
	return labels
}
