package handler

import (
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/shellfinch/internal/auth"
)

const (
	loginCookie   = "__Host-shellfinch-login"
	sessionCookie = "__Host-shellfinch-session"
)

type AuthHandler struct {
	Auth      *auth.Service
	WebOrigin string
}

func setCookie(c *gin.Context, name, value string, ttl time.Duration) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name: name, Value: value, Path: "/", MaxAge: int(ttl.Seconds()),
		Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandler) Login(c *gin.Context) {
	priorLogin, _ := c.Cookie(loginCookie)
	current, _ := c.Cookie(sessionCookie)
	browser, redirect := h.Auth.Begin(priorLogin, current)
	if browser != "" {
		setCookie(c, loginCookie, browser, auth.LoginTTL+auth.SessionTTL)
	}
	c.Redirect(http.StatusSeeOther, redirect)
}

func (h *AuthHandler) Callback(c *gin.Context) {
	browser, _ := c.Cookie(loginCookie)
	query := c.Request.URL.Query()
	var state, code string
	if len(query["state"]) == 1 {
		state = query.Get("state")
	}
	if !query.Has("error") && len(query["code"]) == 1 {
		code = query.Get("code")
	}
	key, err := h.Auth.Finish(c.Request.Context(), browser, state, code)
	if err != nil {
		c.Redirect(http.StatusSeeOther, "/login?error=failed")
		return
	}
	// A delayed callback must not clear a newer attempt's browser binding.
	setCookie(c, sessionCookie, key, auth.SessionTTL)
	c.Redirect(http.StatusSeeOther, "/app")
}

func (h *AuthHandler) Session(c *gin.Context) {
	key, _ := c.Cookie(sessionCookie)
	browser, _ := c.Cookie(loginCookie)
	user, err := h.Auth.Current(c.Request.Context(), browser, key)
	if errors.Is(err, auth.ErrSignedOut) {
		c.Status(http.StatusUnauthorized)
		return
	}
	if err != nil {
		c.Status(http.StatusInternalServerError)
		return
	}
	c.JSON(http.StatusOK, gin.H{"username": user.Username, "createdAt": user.CreatedAt})
}

func (h *AuthHandler) Logout(c *gin.Context) {
	if c.GetHeader("Origin") != h.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	browser, _ := c.Cookie(loginCookie)
	h.Auth.SignOut(browser)
	setCookie(c, sessionCookie, "", -time.Second)
	setCookie(c, loginCookie, "", -time.Second)
	c.Status(http.StatusNoContent)
}
