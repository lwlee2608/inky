package auth

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/github"
)

type GitHub struct {
	OAuth   *oauth2.Config
	UserURL string
}

func NewGitHub(cfg Config) GitHub {
	endpoint := github.Endpoint
	endpoint.AuthStyle = oauth2.AuthStyleInParams
	return GitHub{
		OAuth: &oauth2.Config{
			ClientID:     cfg.ClientID,
			ClientSecret: cfg.ClientSecret,
			RedirectURL:  cfg.WebOrigin + "/api/v1/auth/github/callback",
			Endpoint:     endpoint,
		},
		UserURL: "https://api.github.com/user",
	}
}

type identity struct {
	ID    int64  `json:"id"`
	Login string `json:"login"`
}

func (g GitHub) identify(ctx context.Context, code, verifier string) (identity, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	ctx = context.WithValue(ctx, oauth2.HTTPClient, client)
	token, err := g.OAuth.Exchange(ctx, code, oauth2.VerifierOption(verifier))
	if err != nil {
		// Exchange errors can include the provider's entire response.
		return identity{}, errors.New("GitHub exchange failed")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.UserURL, nil)
	if err != nil {
		return identity{}, err
	}
	token.SetAuthHeader(req)
	resp, err := client.Do(req)
	if err != nil {
		return identity{}, err
	}
	defer resp.Body.Close()
	var user identity
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&user) != nil || user.ID <= 0 || user.Login == "" {
		return identity{}, errors.New("invalid GitHub profile")
	}
	return user, nil
}
