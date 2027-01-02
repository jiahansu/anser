#!/bin/sh
# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the home folder.
#   curl -fsSL https://<hub>/launcher/install.sh | sh -s -- https://<hub>
# The program comes from that hub. With --from-github behind the address it comes from the latest release there, now and at each update.
# Its language is that of the system; --language zh-TW | zh-CN | en names another.
# Remove it: anser-launcher uninstall
set -eu

github() { echo https://github.com/jiahansu/anser/releases/latest/download ; }

# <English> <Traditional Chinese> <Simplified Chinese>. In those: ${name}, for the sh of a Mac takes the letter behind $name into the name.
say() { case $speaks in zh-TW) printf '%s\n' "$2" ;; zh-CN) printf '%s\n' "$3" ;; *) printf '%s\n' "$1" ;; esac; }
die() { say "$@" >&2; exit 1; }

language() { # that of the system, as lib/language.mjs finds it
  name=${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}
  [ -n "$name" ] || [ "$(uname -s)" != Darwin ] ||
    name=$(defaults read -g AppleLanguages 2> /dev/null | sed -n 's/^ *"\{0,1\}\([A-Za-z][A-Za-z-]*\).*/\1/p' | head -n 1)
  [ "${TERM:-}" != linux ] || name=en
  name=$(printf %s "$name" | tr 'A-Z_' 'a-z-')
  case $name in *.utf-8* | *.utf8*) ;; *.*) name=en ;; esac
  case $name in
    zh*-hans*) echo zh-CN ;;
    zh*-hant* | zh*-tw* | zh*-hk* | zh*-mo*) echo zh-TW ;;
    zh | zh[-.@]*) echo zh-CN ;;
    *) echo en ;;
  esac
}

safe() { # <address>: https, but for a hub on this very computer
  case $1 in
    *[!][A-Za-z0-9.:/_~%-]*) false ;;
    https://?*) true ;;
    http://localhost | http://localhost[:/]* | http://127.0.0.1 | http://127.0.0.1[:/]* | 'http://[::1]' | 'http://[::1]'[:/]*) true ;;
    *) false ;;
  esac
}

get() { # <address> <to>; a hub gives them itself, GitHub sends on to where they lie
  case $1 in "$(github)"/*) sent=yes hops=5 ;; *) sent='' hops=0 ;; esac
  if command -v curl > /dev/null; then curl -fsS ${sent:+-L} --proto "=${1%%:*}" --tlsv1.2 -A anser-launcher -o "$2" "$1"
  elif command -v wget > /dev/null; then wget -q --max-redirect="$hops" -U anser-launcher -O "$2" "$1"
  else die "Neither curl nor wget is here. Install one of them first." "這台主機沒有 curl，也沒有 wget。請先安裝其中一個。" "这台主机没有 curl，也没有 wget。请先安装其中一个。"; fi
}

main() {
  hub='' from='' named='' speaks=$(language)
  while [ $# -gt 0 ]; do
    case $1 in
      --from-github) from=$(github) ;;
      --language | --language=*)
        case $1 in *=*) named=${1#*=} ;; *) named=${2:-} ; [ $# -lt 2 ] || shift ;; esac
        case $named in
          auto) ;;
          zh-TW | zh-CN | en) speaks=$named ;;
          *) die "--language takes one of these: auto, zh-TW, zh-CN, en" "--language 後面要加其中一個：auto、zh-TW、zh-CN、en" "--language 后面要加其中一个：auto、zh-TW、zh-CN、en" ;;
        esac ;;
      -*) die "Not known: $1" "沒有這個選項：$1" "没有这个选项：$1" ;;
      *) hub=${1%/} ;;
    esac
    shift
  done
  [ -n "$hub" ] || die "Which hub? Put its address behind the command: sh -s -- https://<your hub>" \
    "要連上哪個雁書？請把網址加在指令後面：sh -s -- https://<你的雁書>" "要连上哪个雁书？请把网址加在命令后面：sh -s -- https://<你的雁书>"
  safe "$hub" || die "The address of a hub begins with https://, and nothing stands behind it: $hub" \
    "雁書的網址要用 https:// 開頭，後面不要加別的：$hub" "雁书的网址要以 https:// 开头，后面不要加其他内容：$hub"
  site=${from:-$hub}
  case $(uname -s) in
    Darwin) how="brew install node (https://nodejs.org)" ;;
    Linux) how="https://nodejs.org/en/download" ;;
    *) die "This script is for Mac and Linux. Windows: $hub/launcher/install.ps1" "這個安裝程式只給 Mac 和 Linux 使用。Windows 請用：$hub/launcher/install.ps1" \
      "这个安装程序只供 Mac 和 Linux 使用。Windows 请用：$hub/launcher/install.ps1" ;;
  esac
  [ "$(id -u)" != 0 ] || [ "${CI:-}" = true ] || say "Note: this installs it for root. Agents of another account are not seen from there." \
    "提醒：這會安裝給 root 使用，看不到其他帳號的 agent。" "提醒：这会安装给 root 使用，看不到其他账号的 agent。"
  command -v node > /dev/null || die "Node.js 24 or newer is needed: $how. Then open a new terminal and run this again." \
    "需要 Node.js 24 以上的版本：${how}。安裝後請打開新的終端機，再執行一次。" "需要 Node.js 24 或更高版本：${how}。安装后请打开新的终端，再运行一次。"
  major=$(node -p 'process.versions.node.split(".")[0]')
  here=$(node --version)
  [ "$major" -ge 24 ] || die "Node.js 24 or newer is needed, this is $here: $how. Then open a new terminal and run this again." \
    "需要 Node.js 24 以上的版本，這裡是 ${here}：${how}。安裝後請打開新的終端機，再執行一次。" "需要 Node.js 24 或更高版本，这里是 ${here}：${how}。安装后请打开新的终端，再运行一次。"

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  files=${from:-$hub/launcher}
  get "$files/anser-launcher.sha256" "$work/sums" || die "$site cannot be reached, or has no launcher to give. Nothing was installed." \
    "連不到 ${site}，或它沒有啟動器可以下載。沒有安裝任何東西。" "无法连接 ${site}，或它没有启动器可以下载。没有安装任何内容。"
  # An older hub answers with its page, whatever it is asked for.
  grep -E '^[0-9a-f]{64} [ *]anser-launcher\.tar\.gz$' "$work/sums" > "$work/sum" || die \
    "$site has no launcher to give yet: it is of an older version. Nothing was installed." "$site 的版本比較舊，還沒有啟動器可以下載。沒有安裝任何東西。" "$site 的版本较旧，还没有启动器可以下载。没有安装任何内容。"
  get "$files/anser-launcher.tar.gz" "$work/anser-launcher.tar.gz" || die "$site does not give anser-launcher.tar.gz. Nothing was installed." \
    "從 $site 下載 anser-launcher.tar.gz 失敗。沒有安裝任何東西。" "从 $site 下载 anser-launcher.tar.gz 失败。没有安装任何内容。"
  (cd "$work" && if command -v sha256sum > /dev/null; then sha256sum -c sum; else shasum -a 256 -c sum; fi) > /dev/null 2>&1 ||
    die "anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed." \
      "下載的 anser-launcher.tar.gz 和 anser-launcher.sha256 記載的不一樣。沒有安裝任何東西。" "下载的 anser-launcher.tar.gz 与 anser-launcher.sha256 中记录的不一致。没有安装任何内容。"
  tar -xzf "$work/anser-launcher.tar.gz" -C "$work"
  node "$work/anser-launcher/anser-launcher.mjs" install ${from:+--from-github} ${named:+--language "$named"}
  rm -rf "$work"
  trap - EXIT

  app=${XDG_DATA_HOME:-$HOME/.local/share}/anser-launcher/anser-launcher.mjs
  # Piped into sh, its input is this script: the questions go to the terminal. An agent has none, and hands the last line to its user.
  if [ -t 1 ] && (: < /dev/tty) 2> /dev/null; then exec node "$app" setup "$hub" < /dev/tty
  else node "$app" next "$hub"; fi
}

main "$@"
