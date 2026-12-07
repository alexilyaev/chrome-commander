#!/bin/zsh
# Drives the unpacked extension in the user's own Chrome on macOS, through
# AppleScript. See AGENTS.md, "Checking a change in your own Chrome".
#
#   live.sh reload     Reload the extension and report the build Chrome runs.
#   live.sh activity   Print the latest activity log entries.
#
# Exit codes: 0 done, 1 Chrome runs another build, 2 cannot check.
# CC_EXTENSION_ID overrides the extension id, CC_SHOT_DIR the screenshot folder,
# and CC_MODE=screenshot skips JavaScript to try the fallback.
set -u

root=${0:a:h:h:h}
# Chrome derives an unpacked extension's id from its folder path (see
# docs/notes.md), so this follows the checkout wherever it lives.
id=${CC_EXTENSION_ID:-$(printf %s "$root/dist" | shasum -a 256 | cut -c1-32 | tr 0-9a-f a-p)}
url="chrome-extension://$id/options.html"
shots=${CC_SHOT_DIR:-${${TMPDIR:-/tmp}%/}/chrome-commander-shots}
command=${1:-reload}

# AppleScript addresses only one Chrome process when several run, and an
# automation browser started with its own profile may be the one it picks.
chromes=$(pgrep -f '^/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' | wc -l | tr -d ' ')
if [[ $chromes != 1 ]]; then
  echo "found $chromes Chrome processes; AppleScript may reach the wrong one." >&2
  echo "Ask the user to close the extra ones (see: ps -o pid,command -p \$(pgrep -d, -f 'MacOS/Google Chrome$'))." >&2
  exit 2
fi

tab_count() {
  osascript - "$url" <<'AS'
on run argv
  set total to 0
  tell application "Google Chrome"
    repeat with w in windows
      try
        set total to total + (count of (tabs of w whose URL starts with item 1 of argv))
      end try
    end repeat
  end tell
  return total
end run
AS
}

open_tab() {
  osascript -e "tell application \"Google Chrome\" to tell window 1 to make new tab with properties {URL:\"$1\"}" >/dev/null
  sleep 1.5
}

# Runs JavaScript in the first options tab. Fails when "Allow JavaScript from
# Apple Events" is off in Chrome's View > Developer menu.
run_js() {
  osascript - "$url" "$1" <<'AS' 2>&1
on run argv
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        if URL of t starts with item 1 of argv then return execute t javascript (item 2 of argv)
      end repeat
    end repeat
  end tell
  error "no options tab"
end run
AS
}

reload_tab() {
  osascript - "$url" <<'AS' >/dev/null 2>&1
on run argv
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in (tabs of w whose URL starts with item 1 of argv)
        reload t
      end repeat
    end repeat
  end tell
end run
AS
  # The reload can close the tab while the loop still walks the tab list.
  return 0
}

# Screenshots only the Chrome window showing the options page: a full-screen
# shot would capture whatever else the user has open.
screenshot() {
  mkdir -p "$shots"
  # A window screenshot shows only its active tab.
  osascript - "$url" <<'AS' >/dev/null
on run argv
  tell application "Google Chrome"
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        if URL of t starts with item 1 of argv then
          set active tab index of w to i
          return
        end if
      end repeat
    end repeat
  end tell
end run
AS
  local window=''
  for _ in {1..10}; do
    window=$(swift "$root/scripts/chrome/window-id.swift" "Chrome Commander")
    [[ -n $window ]] && break
    sleep 0.5
  done
  if [[ -z $window ]]; then
    echo "cannot find the options window; Screen Recording permission may be missing." >&2
    exit 2
  fi
  screencapture -x -o -l "$window" "$shots/$1.png"
}

[[ $(tab_count) == 0 ]] && open_tab "$url"

if [[ ${CC_MODE:-} != screenshot ]] && run_js "1" >/dev/null; then
  mode=js
else
  mode=screenshot
  echo "JavaScript from Apple Events is off or skipped; using screenshots."
fi

case $command in
reload)
  built=$(bun -e "console.log((await Bun.file('$root/dist/manifest.json').json()).version_name)")
  echo "dist:    $built"
  [[ $mode == js ]] && echo "before:  $(run_js "document.getElementById('version').textContent")"

  # The page reloads the extension when dist/ holds a newer build, and the
  # reload closes every extension tab.
  reload_tab
  for _ in {1..20}; do
    [[ $(tab_count) == 0 ]] && break
    sleep 0.5
  done
  if [[ $(tab_count) == 0 ]]; then
    echo "extension reloaded"
    open_tab "$url"
  else
    echo "no reload: Chrome already runs this build"
  fi

  if [[ $mode == js ]]; then
    running=$(run_js "document.getElementById('version').textContent")
    echo "running: $running"
    [[ $running == "v$built" ]] || exit 1
  else
    screenshot options
    swift "$root/scripts/chrome/crop-corner.swift" "$shots/options.png" "$shots/version.png" 900 110
    echo "screenshot: $shots/version.png should read v$built"
  fi
  ;;
activity)
  if [[ $mode == js ]]; then
    # Apple Events scripts run in an isolated world without the extension's
    # chrome.* APIs, so this reads the Activity tab as it is rendered.
    run_js "location.hash = 'activity'; ''" >/dev/null
    sleep 1
    read -r -d '' expand <<'JS'
try {
  const rowFor = (key) =>
    document.querySelector(`.activity-row[data-run="${key}"]`);
  const oneLine = (element, separator) =>
    element.innerText.trim().replace(/\s*\n\s*/g, separator);
  const keys = [...document.querySelectorAll('.activity-row')]
    .slice(0, COUNT)
    .map((row) => row.dataset.run);
  for (const key of keys) {
    if (rowFor(key)?.getAttribute('aria-expanded') === 'false') rowFor(key).click();
  }
  keys
    .map((key) => {
      const row = rowFor(key);
      const lines = [oneLine(row, ' | ')];
      for (const part of row.nextElementSibling?.querySelector('.run')?.children ?? []) {
        if (part.classList.contains('steps')) {
          for (const step of part.children) lines.push('  ' + oneLine(step, ' '));
        } else {
          lines.push('  ' + oneLine(part, ' '));
        }
      }
      return lines.join('\n');
    })
    .join('\n\n') || oneLine(document.getElementById('app'), '\n');
} catch (error) {
  'error: ' + error;
}
JS
    run_js "${expand//COUNT/${2:-5}}"
  else
    osascript - "$url" <<'AS' >/dev/null
on run argv
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        if URL of t starts with item 1 of argv then
          set URL of t to (item 1 of argv) & "#activity"
          return
        end if
      end repeat
    end repeat
  end tell
end run
AS
    sleep 1
    screenshot activity
    echo "screenshot: $shots/activity.png"
  fi
  ;;
*)
  echo "usage: live.sh reload|activity [count]" >&2
  exit 2
  ;;
esac
