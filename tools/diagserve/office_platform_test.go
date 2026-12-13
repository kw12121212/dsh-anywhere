package main

import (
	"path/filepath"
	"testing"
)

func TestDshOfficePlatformAcceptedAndIsolated(t *testing.T) {
	st, err := OpenStore(filepath.Join(t.TempDir(), "diag.json"), nil)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	rDesk := testReport(fixedUUID(991), PlatformDshDesktop, KindError, "2026-12-13T09:00:00Z", "1.17.0", "same err", "at main.js:1")
	rOffice := testReport(fixedUUID(992), PlatformDshOffice, KindError, "2026-12-13T09:01:00Z", "1.17.0", "same err", "at main.js:1")
	if _, err := st.Submit([]Report{rDesk, rOffice}, Source{}); err != nil {
		t.Fatalf("Submit: %v", err)
	}
	officePage, err := st.List(Query{Status: StatusOpen, Platform: PlatformDshOffice})
	if err != nil {
		t.Fatalf("List dsh_office: %v", err)
	}
	if len(officePage.Issues) != 1 || officePage.Issues[0].Platform != PlatformDshOffice {
		t.Fatalf("期望仅返回 1 条 dsh_office issue，实际 %+v", officePage.Issues)
	}
	deskPage, err := st.List(Query{Status: StatusOpen, Platform: PlatformDshDesktop})
	if err != nil {
		t.Fatalf("List dsh_desktop: %v", err)
	}
	if len(deskPage.Issues) != 1 || deskPage.Issues[0].Platform != PlatformDshDesktop {
		t.Fatalf("dsh_office 不得混入 dsh_desktop，实际 %+v", deskPage.Issues)
	}
}
