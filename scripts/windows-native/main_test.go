//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveAppDirNormalizesScriptsEntry(t *testing.T) {
	root := t.TempDir()
	scripts := filepath.Join(root, "scripts")
	if err := os.MkdirAll(scripts, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(scripts, "win-launcher.js"), []byte("//"), 0600); err != nil {
		t.Fatal(err)
	}
	// 发布包布局：EXE 与 scripts/ 同级。
	if got := resolveAppDir(root); !samePath(got, root) {
		t.Fatalf("packaged root changed: %q", got)
	}
	// build-windows-native.ps1 默认输出：EXE 落在 scripts/ 内，安装根应是父目录。
	if got := resolveAppDir(scripts); !samePath(got, root) {
		t.Fatalf("scripts entry not normalised to app root: %q", got)
	}
	// 既没有 scripts/win-launcher.js 也没有 win-launcher.js 时保持原样。
	other := t.TempDir()
	if got := resolveAppDir(other); !samePath(got, other) {
		t.Fatalf("unrelated dir rewritten: %q", got)
	}
}

func TestSourceTreeFallbackOnlyAppliesToCheckouts(t *testing.T) {
	if got := sourceTreeFallbackNode(t.TempDir()); got != "" {
		t.Fatalf("non-checkout must not fall back to a foreign runtime: %q", got)
	}
	checkout := t.TempDir()
	if err := os.MkdirAll(filepath.Join(checkout, ".git"), 0700); err != nil {
		t.Fatal(err)
	}
	if !isSourceTree(checkout) {
		t.Fatal("checkout not detected")
	}
	stub := filepath.Join(checkout, "custom-node.exe")
	if err := os.WriteFile(stub, []byte("stub"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WBSWITCH_NODE", stub)
	if got := sourceTreeFallbackNode(checkout); !samePath(got, stub) {
		t.Fatalf("explicit WBSWITCH_NODE ignored: %q", got)
	}
}

func TestSourceTreeFallbackFindsRealRuntime(t *testing.T) {
	checkout := t.TempDir()
	if err := os.MkdirAll(filepath.Join(checkout, ".git"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WBSWITCH_NODE", "")
	got := sourceTreeFallbackNode(checkout)
	if got == "" {
		t.Skip("本机没有托管 Node，也没有 PATH 里的 node.exe")
	}
	if !strings.HasSuffix(strings.ToLower(got), "node.exe") {
		t.Fatalf("fallback did not resolve a node.exe: %q", got)
	}
	if !pathExists(got) {
		t.Fatalf("fallback returned a missing path: %q", got)
	}
}

func TestVersionNameGreaterComparesNumerically(t *testing.T) {
	for _, item := range []struct {
		a, b string
		want bool
	}{
		{"22.23.4-6", "9.11.0", true},
		{"9.11.0", "22.23.4-6", false},
		{"22.23.4-6", "22.23.4-6", false},
		{"22.10.0", "22.9.0", true},
	} {
		if got := versionNameGreater(item.a, item.b); got != item.want {
			t.Errorf("%s > %s = %v, want %v", item.a, item.b, got, item.want)
		}
	}
}

func TestStartupFailureMessagesPreserveFailureCategory(t *testing.T) {
	for _, item := range []struct {
		code int
		text string
	}{
		{3, "调试端口"}, {11, "权限"}, {12, "身份"}, {13, "保留"},
		{14, "异常退出"}, {15, "更新"}, {4, "启动失败"},
	} {
		message := startupFailureMessage(item.code)
		if !strings.Contains(message, item.text) || !strings.Contains(message, "native-launcher.log") {
			t.Fatalf("code %d lost category or log location: %s", item.code, message)
		}
		if strings.Contains(message, "管理员身份重试") {
			t.Fatal("startup guidance must not request privilege escalation")
		}
	}
}

func TestProcessNameDiffersRequiresPositiveMismatch(t *testing.T) {
	for _, test := range []struct {
		name string
		want bool
	}{
		{"svchost.exe", true},
		{"System", true},
		{"node.exe", false},
		{"NODE.EXE", false},
		{"", false},
	} {
		if got := processNameDiffers(test.name, `C:\WorkDaddy\scripts\runtime\node\node.exe`); got != test.want {
			t.Errorf("name %q: unrelated=%v, want %v", test.name, got, test.want)
		}
	}
	if processNameDiffers("node.exe", "") {
		t.Fatal("missing expected identity must stay fail-closed")
	}
}

func TestExactInspectionStillRejectsWrongPath(t *testing.T) {
	expectedPath := filepath.Join(t.TempDir(), filepath.Base(os.Args[0]))
	active, code, err := inspectExactProcess(os.Getpid(), expectedPath, "test")
	if active || code != exitIdentityMismatch || err == nil {
		t.Fatalf("wrong executable path accepted: active=%v code=%d err=%v", active, code, err)
	}
}

func TestProtectedMatchingProcessStillFailsClosed(t *testing.T) {
	active, code, err := inspectExactProcess(4, `C:\Windows\System32\System`, "test")
	if active || code != exitAccessDenied || err == nil {
		t.Fatalf("protected matching name accepted: active=%v code=%d err=%v", active, code, err)
	}
}

func TestLifecycleIgnoresRecycledSystemPID(t *testing.T) {
	// PID 4 is the protected System process, never a WorkDaddy Node process.
	// Exercise the real Windows access-denied inspection without terminating it.
	t.Setenv("APPDATA", t.TempDir())
	appDir := t.TempDir()
	dir, err := dataDir(profileCN)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"watchdog.pid":          "4",
		".daemon.lock":          `{"pid":4}`,
		"account-data-sentinel": "preserve",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if code := stopLifecycle(profileCN, appDir, false); code != 0 {
		t.Fatalf("stale PID for protected unrelated process blocks cleanup: %d", code)
	}
	for _, name := range []string{"watchdog.pid", ".daemon.lock"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Fatalf("stale %s remains: %v", name, err)
		}
	}
	if data, err := os.ReadFile(filepath.Join(dir, "account-data-sentinel")); err != nil || string(data) != "preserve" {
		t.Fatalf("unrelated data changed: %v", err)
	}
	if records, err := enumerateProcesses(); err != nil {
		t.Fatal(err)
	} else {
		for _, record := range records {
			if record.PID == 4 {
				return
			}
		}
		t.Fatal("System process disappeared")
	}
}

func TestLifecycleIgnoresRecycledReadablePID(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	dir, err := dataDir(profileCodeCN)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	// The test executable has a readable path but is not bundled Node.
	if err := os.WriteFile(filepath.Join(dir, ".daemon.lock"), []byte(fmt.Sprintf(`{"pid":%d}`, os.Getpid())), 0600); err != nil {
		t.Fatal(err)
	}
	if code := stopLifecycle(profileCodeCN, t.TempDir(), false); code != 0 {
		t.Fatalf("recycled PID for unrelated readable process blocks cleanup: %d", code)
	}
	if _, err := os.Stat(filepath.Join(dir, ".daemon.lock")); !os.IsNotExist(err) {
		t.Fatalf("stale lock remains: %v", err)
	}
}
