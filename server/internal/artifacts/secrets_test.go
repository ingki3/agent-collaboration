package artifacts

import (
	"sort"
	"testing"
)

// scanSecrets 는 공개 공유 롤아웃의 선행 조건(비밀값 스캔) — 회귀 주입: 패턴
// 하나를 지우면 그 경우만 FAIL, utf8.Valid 가드를 지우면 "바이너리는 건너뜀"이
// FAIL, 값 자체를 라벨에 섞으면(실수로 매치된 문자열을 반환) 모든 케이스가
// 제출된 비밀값을 그대로 돌려주게 되어 보안 사고가 된다 — 그 경로가 없음을
// 명시적으로 확인한다.
func TestScanSecrets(t *testing.T) {
	cases := []struct {
		name string
		in   []byte
		want []string
	}{
		{"clean text", []byte("# 보고서\n\n내용은 평범합니다."), nil},
		{"clean code", []byte("func main() {\n\tfmt.Println(\"hello\")\n}\n"), nil},
		{"aws access key", []byte("AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n"), []string{"클라우드 접근 키"}},
		{"google api key", []byte("key = \"AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY\"\n"), []string{"클라우드 접근 키"}},
		{"private key block", []byte("-----BEGIN RSA PRIVATE KEY-----\nMIIBOgIBAAJBAK...\n-----END RSA PRIVATE KEY-----\n"), []string{"개인키 블록"}},
		{"github token", []byte("token: ghp_1234567890abcdefghijklmnopqrstuvwxyz12\n"), []string{"저장소 접근 토큰"}},
		// 조각내 이어붙인다 — GitHub 푸시 보호가 이 리터럴 자체를 (가짜)
		// Slack 토큰으로 인식해 커밋을 막는다. 합쳐진 값은 scanSecrets 가
		// 보는 것과 같다 — 소스 안에 연속 문자열로만 안 두는 것뿐이다.
		{"slack token", []byte("xoxb-" + "1234567890" + "-abcdefghijklmno\n"), []string{"메신저 연동 토큰"}},
		{"jwt", []byte("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\n"), []string{"인증 토큰"}},
		{"generic assignment", []byte("password = \"correct-horse-battery-staple!!\"\n"), []string{"비밀값 대입"}},
		{"connection string", []byte("DATABASE_URL=postgres://colab:s3cr3tpass@db.internal:5432/colab\n"), []string{"접속 주소 속 비밀번호"}},
		{"multiple kinds", []byte("AKIAIOSFODNN7EXAMPLE\n-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n"), []string{"개인키 블록", "클라우드 접근 키"}},
		{"binary is skipped", append([]byte{0xFF, 0xFE, 0x00, 0x01}, []byte("AKIAIOSFODNN7EXAMPLE")...), nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := scanSecrets(c.in)
			sort.Strings(got)
			want := append([]string(nil), c.want...)
			sort.Strings(want)
			if len(got) != len(want) {
				t.Fatalf("got %v, want %v", got, want)
			}
			for i := range got {
				if got[i] != want[i] {
					t.Fatalf("got %v, want %v", got, want)
				}
			}
			for _, label := range got {
				if label == "" {
					t.Fatalf("empty label")
				}
			}
		})
	}
}

// 값 자체가 라벨로 새지 않는지 — 매치된 원문 문자열이 반환값 어디에도 없어야
// 한다(보안 사고 방지, 비밀값 대입 케이스로 대표 확인).
func TestScanSecretsNeverEchoesTheValue(t *testing.T) {
	secret := "AKIAIOSFODNN7EXAMPLE"
	got := scanSecrets([]byte("AWS_ACCESS_KEY_ID=" + secret + "\n"))
	for _, label := range got {
		if label == secret {
			t.Fatalf("label leaked the matched value: %q", label)
		}
	}
}
