package auth

import (
	"errors"
	"net/url"
)

type Config struct {
	WebOrigin    string
	ClientID     string
	ClientSecret string
}

func (c Config) Validate() error {
	u, err := url.Parse(c.WebOrigin)
	if err != nil || u.Hostname() == "" || c.WebOrigin != u.Scheme+"://"+u.Host ||
		(u.Scheme != "https" && !(u.Scheme == "http" && u.Hostname() == "localhost")) {
		return errors.New("auth.webOrigin must be an HTTPS origin or http://localhost with an optional port")
	}
	if (c.ClientID == "") != (c.ClientSecret == "") {
		return errors.New("set both auth.clientID and auth.clientSecret to enable GitHub sign-in")
	}
	return nil
}
