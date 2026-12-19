package http

import (
	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/shellfinch/internal/api/http/handler"
	"github.com/lwlee2608/shellfinch/internal/api/http/middleware"
	"github.com/lwlee2608/shellfinch/internal/auth"
)

type Config struct {
	Port uint
}

type Services struct {
	Auth      *auth.Service
	WebOrigin string
}

func SetupRoute(engine *gin.Engine, srvs *Services) {
	engine.Use(middleware.RequestLogger())
	// Log the status, not Gin's recovery dump with the request URI and cookies.
	engine.Use(gin.RecoveryWithWriter(nil))
	engine.Use(middleware.ErrorHandler())

	healthHandler := handler.NewHealthHandler()

	engine.GET("/health", healthHandler.Check)

	h := handler.AuthHandler{Auth: srvs.Auth, WebOrigin: srvs.WebOrigin}
	api := engine.Group("/api/v1", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Header("Referrer-Policy", "no-referrer")
	})
	api.GET("/admin/users", h.Users)
	group := api.Group("/auth")
	group.GET("/github", h.Login)
	group.GET("/github/callback", h.Callback)
	group.GET("/session", h.Session)
	group.POST("/visit", h.Visit)
	group.POST("/logout", h.Logout)
}
