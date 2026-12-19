package main

import (
	"errors"
	"os"
	"strings"

	"github.com/joho/godotenv"
	"github.com/lwlee2608/adder"

	"github.com/lwlee2608/shellfinch/internal/api/http"
	"github.com/lwlee2608/shellfinch/internal/auth"
	"github.com/lwlee2608/shellfinch/internal/db"
)

type Config struct {
	Log  LogConfig
	Http http.Config
	DB   db.Config
	Auth auth.Config
}

var config Config

func loadEnv() error {
	// Only an absent file is optional. A broken symlink must not restore YAML grants.
	if _, err := os.Lstat(".env"); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	values, err := godotenv.Read(".env")
	if err != nil {
		return err
	}
	// godotenv.Overload discards errors from Setenv.
	for name, value := range values {
		if err := os.Setenv(name, value); err != nil {
			return err
		}
	}
	return nil
}

func InitConfig() error {
	if err := loadEnv(); err != nil {
		// Parser errors can contain secrets from the file.
		return errors.New("could not load .env")
	}

	adder.SetConfigName("application")
	adder.AddConfigPath(".")
	adder.SetConfigType("yaml")
	adder.SetEnvKeyReplacer(strings.NewReplacer(".", "_"))
	adder.AutomaticEnv()

	if err := adder.ReadInConfig(); err != nil {
		return err
	}

	if err := adder.Unmarshal(&config); err != nil {
		return err
	}

	// Adder skips empty env values. An explicit empty allowlist revokes YAML grants.
	if ids, set := os.LookupEnv("AUTH_ADMINIDS"); set && ids == "" {
		config.Auth.AdminIDs = ""
	}

	initLogger(config.Log.Level)

	return config.Auth.Validate()
}
