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
	browser, redirect := h.Auth.Begin(priorLogin)
	if browser == "" {
		c.Redirect(http.StatusSeeOther, "/login?error=unavailable")
		return
	}
	setCookie(c, loginCookie, browser, auth.LoginTTL)
	c.Redirect(http.StatusSeeOther, redirect)
}

func (h *AuthHandler) Callback(c *gin.Context) {
	browser, _ := c.Cookie(loginCookie)
	previous, _ := c.Cookie(sessionCookie)
	query := c.Request.URL.Query()
	var code string
	if !query.Has("error") && len(query["code"]) == 1 && len(query["state"]) == 1 {
		code = query.Get("code")
	}
	key, err := h.Auth.Finish(c.Request.Context(), browser, query.Get("state"), code, previous)
	if err != nil {
		c.Redirect(http.StatusSeeOther, "/login?error=failed")
		return
	}
	// A failed replay must not clear the cookie that lets logout cancel an in-flight callback.
	setCookie(c, loginCookie, "", -time.Second)
	setCookie(c, sessionCookie, key, auth.SessionTTL)
	c.Redirect(http.StatusSeeOther, "/app")
}

func (h *AuthHandler) Session(c *gin.Context) {
	key, _ := c.Cookie(sessionCookie)
	user, err := h.Auth.Current(c.Request.Context(), key)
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
	key, _ := c.Cookie(sessionCookie)
	browser, _ := c.Cookie(loginCookie)
	h.Auth.SignOut(key, browser)
	setCookie(c, sessionCookie, "", -time.Second)
	setCookie(c, loginCookie, "", -time.Second)
	c.Status(http.StatusNoContent)
}
