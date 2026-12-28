#!/bin/sh
# Builds the app once and plays recordings on the one simulator everybody shares ("lydie-shared"), when it is
# this command's turn (scripts/heavy.sh).
#   ./verify.sh                    every contract, and the tests that are no recording
#   ./verify.sh trash movePage     these contracts
#   ./verify.sh home-arrange       one recording
#   ./verify.sh pageText           a file of tests by its name (UITests/PageTextTests.swift)
#   ./verify.sh --core             the core's own recordings on this host (packages/runtime/conformance)
#   ./verify.sh --host             the host's checks: keychain, an install over the old app, shared things
#   ./verify.sh --kill --leaving   some of them (AGENTS.md, "Checks")
# A line for each recording, with the first thing that differs; fails when one does.
cd "$(dirname "$0")" && exec ../../scripts/heavy.sh bun verify.ts "$@"
