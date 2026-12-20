GO = $(shell which go 2>/dev/null)
DOCKER = $(shell which docker 2>/dev/null)

APP             := inky
VERSION         ?= $(shell cat VERSION)
COMMIT_SHA      ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo dev)
LDFLAGS         := -ldflags "-X main.AppVersion=$(VERSION)-$(COMMIT_SHA)"
IMAGE           ?= $(APP)-server

.PHONY: all help build clean run test test-browser test-scan test-remote dep generate docker

all: clean build

help:
	@echo "Usage: make <target>"
	@echo
	@echo "Targets:"
	@echo "  all         Clean and build the binary"
	@echo "  help        Show this help"
	@echo "  dep         Install build/dev dependencies (sqlc)"
	@echo "  clean       Remove build artifacts and clear the test cache"
	@echo "  build       Build the application binary into bin/"
	@echo "  run         Run the application from source"
	@echo "  test        Run unit tests"
	@echo "  test-browser  Run local sign-in and console checks with Chrome and installed web dependencies"
	@echo "  test-scan   Run local pairing checks with tmux, Chrome and installed Pi and web dependencies"
	@echo "  test-remote Run local sharing checks (optional CASE=list, CASE=chat, CASE=prompt or CASE=run)"
	@echo "  generate    Regenerate sqlc code from SQL queries"
	@echo "  docker      Build Docker image tagged with version and latest"

dep:
	$(GO) install github.com/sqlc-dev/sqlc/cmd/sqlc@v1.29.0
clean:
	$(GO) clean -testcache
	$(RM) -rf bin/*
build:
	$(GO) build -o bin/$(APP) $(LDFLAGS) ./cmd/$(APP)
run:
	$(GO) run $(LDFLAGS) ./cmd/$(APP)
test:
	$(GO) test ./...
test-browser:
	$(GO) test -tags browser -run '^TestSignInBrowser$$' -count=1 -timeout 90s -v ./internal/api/http
test-scan:
	$(GO) test -tags browser -run '^TestScanBrowser$$' -count=1 -timeout 130s -v ./internal/api/http
test-remote:
	$(GO) test -tags browser -run '^TestRemoteBrowser$$' -count=1 -timeout 175s -v ./internal/api/http
generate:
	sqlc generate
docker:
	$(DOCKER) build --build-arg COMMIT_SHA=$(COMMIT_SHA) -t $(IMAGE):$(VERSION) -t $(IMAGE):latest .
