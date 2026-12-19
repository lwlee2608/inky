package main

import (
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

func InitConfig() error {
	_ = godotenv.Overload()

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
