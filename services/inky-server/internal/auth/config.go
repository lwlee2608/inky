package auth

import (
	"errors"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

type Config struct {
	WebOrigin    string
	ClientID     string
	ClientSecret string
	AdminIDs     string
}

func (c Config) AdminGitHubIDs() ([]int64, error) {
	var ids []int64
	if c.AdminIDs == "" {
		return nil, nil
	}
	for part := range strings.SplitSeq(c.AdminIDs, ",") {
		id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64)
		if err != nil || id <= 0 {
			return nil, errors.New("auth.adminIDs must be a comma-separated list of positive numeric GitHub IDs")
		}
		ids = append(ids, id)
	}
	return ids, nil
}

var dnsName = regexp.MustCompile(`^([a-z0-9-]+\.)*[a-z][a-z0-9-]*\.?$`)

// Visit and logout compare Origin exactly. Accept the browser's serialized form only.
func browserOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "https" && !(u.Scheme == "http" && u.Hostname() == "localhost")) {
		return false
	}
	host := u.Hostname()
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Is4In6() || ip.Zone() != "" {
			return false
		}
		host = ip.String()
		if ip.Is6() {
			host = "[" + host + "]"
		}
	} else if !dnsName.MatchString(host) {
		return false
	}
	if p := u.Port(); p != "" {
		port, err := strconv.ParseUint(p, 10, 16)
		defaultPort := (u.Scheme == "http" && port == 80) || (u.Scheme == "https" && port == 443)
		if err != nil || port == 0 || strings.HasPrefix(p, "0") || defaultPort {
			return false
		}
		host += ":" + p
	}
	return origin == u.Scheme+"://"+host
}

func (c Config) Validate() error {
	if !browserOrigin(c.WebOrigin) {
		return errors.New("auth.webOrigin must be an HTTPS origin or http://localhost; use lowercase, omit default ports and trailing slash")
	}
	if (c.ClientID == "") != (c.ClientSecret == "") {
		return errors.New("set both auth.clientID and auth.clientSecret to enable GitHub sign-in")
	}
	return nil
}
