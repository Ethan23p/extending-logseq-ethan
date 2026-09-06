#!/usr/bin/env bash
#
# Reverts the cutover install.sh made: restores whatever `logseq` resolved to
# before this package existed, or removes the shim outright if nothing was
# backed up. Run from Git Bash — same requirement as install.sh.
#
# This is the command every installed shim points back to (see the "Remove:"
# line `cat ~/bin/logseq` shows), so a human forgetting how this package
# works still has an exit door in front of them.

set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3)
else
  BOLD=""; DIM=""; RESET=""; GREEN=""; YELLOW=""
fi

say()  { printf '  %s\n' "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }
ok()   { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

printf '\n%s%s  Bounded-Graph-Access uninstall%s\n\n' "$BOLD" "$YELLOW" "$RESET"

BIN="$HOME/bin"

# ── entry points ────────────────────────────────────────────────────────────
if [[ -f "$BIN/logseq" ]] && grep -q "Bounded-Graph-Access" "$BIN/logseq" 2>/dev/null; then
  if [[ -f "$BIN/logseq.bak" ]]; then
    say "Restoring the shim that was there before this package took over PATH."
    if confirm "Restore $BIN/logseq.bak over $BIN/logseq?"; then
      cp "$BIN/logseq.bak" "$BIN/logseq"
      ok "restored $BIN/logseq from $BIN/logseq.bak"
      note "the backup itself was left in place — remove it by hand once you're sure"
    else
      say "Skipped."
    fi
  else
    say "No backup was recorded, so there is nothing to restore to — removing"
    say "the shim reverts PATH resolution to whatever it would find next"
    say "(normally WindowsApps\\logseq.cmd)."
    if confirm "Remove $BIN/logseq?"; then
      rm -f "$BIN/logseq"
      ok "removed $BIN/logseq"
    else
      say "Skipped."
    fi
  fi
else
  note "$BIN/logseq does not look like a Bounded-Graph-Access shim — leaving it alone"
fi

if [[ -f "$BIN/logseq.cmd" ]] && grep -q "Bounded-Graph-Access" "$BIN/logseq.cmd" 2>/dev/null; then
  if confirm "Remove $BIN/logseq.cmd? (there is no pre-install version of this file to restore)"; then
    rm -f "$BIN/logseq.cmd"
    ok "removed $BIN/logseq.cmd"
  else
    say "Skipped."
  fi
else
  note "$BIN/logseq.cmd not present, or not one of ours — leaving it alone"
fi

# ── PreToolUse guard ────────────────────────────────────────────────────────
SETTINGS="$HOME/.claude/settings.json"
if [[ -f "$SETTINGS" ]] && grep -q "guard-logseq" "$SETTINGS" 2>/dev/null; then
  if confirm "Remove the guard-logseq PreToolUse hook from $SETTINGS?"; then
    node -e '
const fs = require("fs");
const [file] = process.argv.slice(1);
const s = JSON.parse(fs.readFileSync(file, "utf8"));
if (s.hooks && Array.isArray(s.hooks.PreToolUse)) {
  s.hooks.PreToolUse = s.hooks.PreToolUse.filter(
    (h) => !(h.hooks || []).some((x) => (x.command || "").includes("guard-logseq"))
  );
  if (!s.hooks.PreToolUse.length) delete s.hooks.PreToolUse;
}
fs.writeFileSync(file, JSON.stringify(s, null, 2) + "\n");
' "$(cygpath -m "$SETTINGS" 2>/dev/null || echo "$SETTINGS")"
    ok "removed the guard-logseq hook from $SETTINGS"
    note "restart Claude Code for the hook change to take effect"
  else
    say "Skipped."
  fi
else
  note "no guard-logseq hook found in $SETTINGS"
fi

# ── config and cache ────────────────────────────────────────────────────────
PKG_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Both current locations, plus both pre-move ones — an install that predates
# the move leaves files in the home directory that nothing will read again.
CANDIDATES=(
  "$PKG_DIR/config.json"
  "$PKG_DIR/cache.json"
  "$HOME/.bounded-graph-access.json"
  "$HOME/.bounded-graph-access-cache.json"
)
[[ -n "${BOUNDED_GRAPH_ACCESS_CONFIG:-}" ]] && CANDIDATES+=("$BOUNDED_GRAPH_ACCESS_CONFIG")

PRESENT=()
for f in "${CANDIDATES[@]}"; do
  [[ -f "$f" ]] && PRESENT+=("$f")
done

if (( ${#PRESENT[@]} )); then
  say "Config and cache files were left on disk (they hold no secrets — graph"
  say "name, tag names, a page name, and cached ids)."
  for f in "${PRESENT[@]}"; do note "  $f"; done
  if confirm "Delete them too?"; then
    rm -f "${PRESENT[@]}"
    ok "deleted"
  else
    say "Left in place."
  fi
fi

# ── what's left ─────────────────────────────────────────────────────────────
printf '\n%s%s  Done%s\n\n' "$BOLD" "$GREEN" "$RESET"
say "Not touched, and safe to leave: the Windows user PATH entry for $BIN. It"
say "is neutral once the shim is gone or restored — PATH just resolves past"
say "it to whatever came next (normally WindowsApps)."
say "If you want it gone anyway, it's in the Windows environment variables"
say "editor under your user PATH."
printf '\n'
say "Open a new terminal for any of this to take effect — an already-open"
say "shell keeps its old resolution."
printf '\n'
