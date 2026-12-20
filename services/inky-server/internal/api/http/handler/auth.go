package handler

import (
	"crypto/rand"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/inky/internal/auth"
	"github.com/lwlee2608/inky/internal/db/sqlc"
)

const (
	deviceCookie  = "__Host-inky-device"
	loginCookie   = "__Host-inky-login"
	sessionCookie = "__Host-inky-session"
)

type AuthHandler struct {
	Auth      *auth.Service
	WebOrigin string
	Pairing   bool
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
	var marker string
	if h.Pairing {
		marker, _ = c.Cookie(deviceCookie)
		if len(marker) != 26 {
			marker = rand.Text()
		}
	}
	key, err := h.Auth.Finish(c.Request.Context(), browser, state, code, h.WebOrigin, marker)
	if err != nil {
		c.Redirect(http.StatusSeeOther, "/login?error=failed")
		return
	}
	// A delayed callback must not clear a newer attempt's browser binding.
	setCookie(c, sessionCookie, key, auth.SessionTTL)
	if h.Pairing {
		// Revocation handle only. Not a login credential or proof of a link.
		setCookie(c, deviceCookie, marker, 365*24*time.Hour)
	}
	c.Redirect(http.StatusSeeOther, "/app")
}

func sessionCookies(c *gin.Context) (string, string) {
	browser, _ := c.Cookie(loginCookie)
	key, _ := c.Cookie(sessionCookie)
	return browser, key
}

func sessionError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, auth.ErrSignedOut):
		c.Status(http.StatusUnauthorized)
	case errors.Is(err, auth.ErrNotAdmin):
		c.Status(http.StatusForbidden)
	default:
		c.Status(http.StatusInternalServerError)
	}
}

func (h *AuthHandler) Session(c *gin.Context) {
	browser, key := sessionCookies(c)
	user, err := h.Auth.Current(c.Request.Context(), browser, key)
	h.account(c, user, err)
}

func (h *AuthHandler) Visit(c *gin.Context) {
	if c.GetHeader("Origin") != h.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	browser, key := sessionCookies(c)
	user, err := h.Auth.Visit(c.Request.Context(), browser, key)
	h.account(c, user, err)
}

func (h *AuthHandler) account(c *gin.Context, user sqlc.User, err error) {
	if err != nil {
		sessionError(c, err)
		return
	}
	data := gin.H{"username": user.Username, "createdAt": user.CreatedAt, "admin": h.Auth.IsAdmin(user.GithubID)}
	if h.Pairing {
		browser, key := sessionCookies(c)
		view := h.Auth.View(browser, key, user.GithubID)
		if view == "" {
			c.Status(http.StatusUnauthorized)
			return
		}
		data["pairing"] = gin.H{"view": view, "account": strconv.FormatInt(user.GithubID, 10)}
	}
	c.JSON(http.StatusOK, data)
}

func (h *AuthHandler) Users(c *gin.Context) {
	browser, key := sessionCookies(c)
	users, viewID, err := h.Auth.ListUsers(c.Request.Context(), browser, key)
	if err != nil {
		sessionError(c, err)
		return
	}
	rows := make([]gin.H, 0, len(users))
	for _, u := range users {
		var lastVisit *time.Time
		if u.LastVisitMs.Valid {
			at := time.UnixMilli(u.LastVisitMs.Int64).UTC()
			lastVisit = &at
		}
		rows = append(rows, gin.H{
			"username": u.Username, "createdAt": u.CreatedAt.UTC(),
			"lastVisit": lastVisit, "activeDays": u.ActiveDays,
		})
	}
	c.Header("X-Inky-View", viewID)
	c.JSON(http.StatusOK, rows)
}

func (h *AuthHandler) Logout(c *gin.Context) {
	if c.GetHeader("Origin") != h.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	browser, key := sessionCookies(c)
	view := c.GetHeader("X-Inky-View")
	if !h.Auth.SignOut(browser, key, view) {
		c.Status(http.StatusUnauthorized)
		return
	}
	if view == "" {
		setCookie(c, sessionCookie, "", -time.Second)
		setCookie(c, loginCookie, "", -time.Second)
	}
	c.Status(http.StatusNoContent)
}
