package handler

import (
	"context"
	"testing"
	"time"
)

func TestInvitationUsesEarlierDeadline(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), lifetime)
	defer cancel()
	start := time.Now()
	inv := invitation{ctx: ctx, expires: start.Add(lifetime)}
	if got := inv.remaining(start.Add(lifetime)); got > 0 {
		t.Fatal("wall-clock expiry must win while the context is still live")
	}
	if got := inv.remaining(start.Add(lifetime - time.Second)); got != time.Second {
		t.Fatalf("late scan got %s", got)
	}
	if got := inv.remaining(start.Add(-time.Hour)); got > lifetime || got <= 0 {
		t.Fatalf("clock rollback changed lifetime to %s", got)
	}
}
