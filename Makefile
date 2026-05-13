.PHONY: up down backend simulate frontend ios android logs clean

# ── Infrastructure ───────────────────────────────────────────────

## Start backend only
backend:
	docker compose up --build backend

## Start backend + location simulator (fake GPS)
up:
	docker compose --profile simulate up --build

## Stop everything
down:
	docker compose --profile simulate down

## Follow all container logs
logs:
	docker compose --profile simulate logs -f

## Remove containers, networks, and volumes
clean:
	docker compose --profile simulate down -v --remove-orphans

# ── Frontend (runs locally, not in Docker) ───────────────────────

## Install frontend dependencies
install:
	cd frontend && npm install

## Start Expo dev server (Metro bundler) — scan QR with Expo Go or dev build
frontend:
	cd frontend && npx expo start

## Build and run on iOS Simulator (one-time native build required for react-native-maps)
ios:
	cd frontend && npx expo run:ios

## Build and run on Android Emulator
android:
	cd frontend && npx expo run:android

# ── Simulator (standalone, without Docker) ───────────────────────

## Run the Python location simulator locally (requires pip install -r simulator/requirements.txt)
sim-local:
	cd simulator && python simulate.py

# ── Helpers ──────────────────────────────────────────────────────

## Print active sessions on the backend
sessions:
	curl -s http://localhost:8000/sessions | python3 -m json.tool
