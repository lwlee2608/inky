package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"

	internalhttp "github.com/lwlee2608/inky/internal/api/http"
	"github.com/lwlee2608/inky/internal/auth"
	"github.com/lwlee2608/inky/internal/db"
)

var AppVersion = "dev"

func main() {
	if err := InitConfig(); err != nil {
		slog.Error("Failed to init config", "error", err)
		os.Exit(1)
	}

	adminIDs, err := config.Auth.AdminGitHubIDs()
	if err != nil {
		slog.Error("Invalid admin configuration", "error", err)
		os.Exit(1)
	}

	slog.Info("inky", "version", AppVersion)

	if config.DB.Path == "" {
		slog.Error("db.path is required")
		os.Exit(1)
	}

	dbPool, err := db.InitDB(context.Background(), config.DB)
	if err != nil {
		slog.Error("failed to initialize database", "error", err)
		os.Exit(1)
	}
	defer dbPool.Close()

	if err := db.RunMigrations(dbPool); err != nil {
		slog.Error("failed to run migrations", "error", err)
		os.Exit(1)
	}

	services := &internalhttp.Services{
		Auth:      auth.New(auth.NewGitHub(config.Auth), dbPool, time.Now, adminIDs),
		WebOrigin: config.Auth.WebOrigin,
		Pairing:   config.Http.Pairing,
		Now:       time.Now,
	}

	gin.SetMode(gin.ReleaseMode)
	engine := gin.New()
	// Private ranges cover nginx on the VM and Railway. Behind a public proxy (GKE load balancer, Cloudflare), add its ranges or set TrustedPlatform.
	engine.SetTrustedProxies([]string{"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"})
	internalhttp.SetupRoute(engine, services)

	server := &http.Server{
		Addr:              fmt.Sprintf(":%d", config.Http.Port),
		Handler:           engine,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	slog.Info("Starting HTTP server", "address", server.Addr)
	go func() {
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("HTTP server error", "error", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	stop()

	slog.Info("Shutting down HTTP server")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		slog.Error("HTTP server shutdown error", "error", err)
	}
}
