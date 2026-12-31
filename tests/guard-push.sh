#!/usr/bin/env bash
# GrowthKit MCP — Selbsttest fuer .claude/hooks/guard-push.sh
#
#   ./tests/guard-push.sh
#
# Exit 0 = alle Faelle korrekt. Exit 1 = mindestens einer falsch.
# Exit 2 = Setup-Fehler (Guard fehlt, jq/git fehlt).
# Kein `set -e`: alle Faelle sollen laufen, damit ein Durchlauf das volle Bild zeigt.
#
# WARUM DIESE DATEI. Der Guard setzt §3 lokal durch und ist getrackt — aber bis
# hierher prueft ihn nichts. Das Risiko ist einseitig: faellt er KAPUTT, ist er
# fail-closed und lehnt ab, das faellt sofort auf. Wird er DURCHLAESSIGER, faellt
# es niemandem auf. Genau die Richtung war ungeschuetzt.
#
# SCHNITTSTELLE. Der Guard ist ein Filter, kein Kommando: Hook-Event als JSON auf
# stdin (gelesen wird nur .tool_input.command), Entscheidung als JSON auf stdout
# (hookSpecificOutput.permissionDecision), Exit-Code immer 0. Aufgerufen wird er
# hier als normaler Prozess mit einer Pipe — das triggert keinen Hook.
#
# WARUM DIE FAELLE IN DIESER DATEI STEHEN und nicht in der Kommandozeile: laeuft
# der Test unter Claude Code, inspiziert der LEBENDE Guard den Aufrufbefehl. Ein
# Inline-Aufruf mit eingebettetem Push-String wird von ihm abgelehnt. `bash
# tests/guard-push.sh` enthaelt keinen — deshalb gehoeren die Faelle hier hinein.
#
# WARUM TEMPORAERE REPOS. Der Guard liest den aktuellen Branch aus dem cwd, und
# der ist im CI NICHT stabil: das push-Event checkt einen Branch aus, das
# pull_request-Event einen Merge-Ref im detached HEAD (an zwei echten Laeufen
# verifiziert). Derselbe Test haette pro Trigger ein anderes Ergebnis. Deshalb
# bringt er seine Repo-Zustaende selbst mit.
#
# Vor jedem Commit:  bash -n tests/guard-push.sh

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GUARD="$REPO_ROOT/.claude/hooks/guard-push.sh"

PASS=0; FAIL=0
ok(){ printf '  \033[32m✓\033[0m %s\n' "$1"; PASS=$((PASS+1)); }
ko(){ printf '  \033[31m✗\033[0m %s\n' "$1"; FAIL=$((FAIL+1)); }
sec(){ printf '\n\033[1m%s\033[0m\n' "$1"; }

# §18a (c): ein fehlender Guard ist ein FEHLER, kein Grund zum Ueberspringen. Eine
# Pruefung, die verschwindet, sobald ihr Eingang verschwindet, ist keine Pruefung.
if [ ! -f "$GUARD" ]; then
  echo "Guard nicht gefunden: $GUARD — nichts zu pruefen, das ist ein Fehler." >&2
  exit 2
fi
if [ ! -s "$GUARD" ]; then
  echo "Guard ist leer: $GUARD — nichts zu pruefen, das ist ein Fehler." >&2
  exit 2
fi
command -v jq  >/dev/null || { echo "jq fehlt"  >&2; exit 2; }
command -v git >/dev/null || { echo "git fehlt" >&2; exit 2; }

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

# --- Repo-Zustaende, die der Guard lesen soll --------------------------------
mkrepo(){ # mkrepo <dir> <branch>
  mkdir -p "$1"
  git -C "$1" init -q -b "$2" 2>/dev/null || { git -C "$1" init -q; git -C "$1" checkout -q -b "$2"; }
  git -C "$1" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
}
mkrepo "$TMP/feature" "feature/x"
mkrepo "$TMP/onmain"  "main"
mkrepo "$TMP/detach"  "feature/x"
git -C "$TMP/detach" checkout -q --detach HEAD
mkrepo "$TMP/alias"   "feature/x"
git -C "$TMP/alias" config alias.p push

# --- PATH ohne jq, portabel ---------------------------------------------------
# NICHT ueber PATH=/usr/bin:/bin: wo jq liegt, ist maschinenabhaengig (hier
# ~/.local/bin, auf dem Runner /usr/bin). Stattdessen ein Verzeichnis mit genau
# den Werkzeugen, die der Guard sonst braucht — und ohne jq.
#
# `bash` gehoert in die Liste: der Aufruf unten ist `env -i PATH=$NOJQ … bash …`,
# und env sucht bash in genau diesem PATH. Ohne den Symlink scheitert schon env
# mit "No such file or directory" — der Fall waere dann ROT AUS DEM FALSCHEN
# GRUND und saehe aus wie ein Guard-Fehler. Genau einmal passiert.
NOJQ="$TMP/nojq-bin"; mkdir -p "$NOJQ"
for t in bash cat git grep awk sed tr; do
  p=$(command -v "$t" 2>/dev/null) && ln -sf "$p" "$NOJQ/$t"
done
[ -x "$NOJQ/bash" ] || { echo "bash nicht verlinkbar — der jq-Fall waere nicht aussagekraeftig" >&2; exit 2; }

COVERED=""
# check <label> <repo-dir> <erwartet: allow|deny> <kommando> [pathoverride]
check(){
  local label="$1" dir="$2" want="$3" cmd="$4" pathov="${5:-}"
  COVERED="$COVERED $label"

  local payload out got
  payload=$(printf '{"tool_name":"Bash","tool_input":{"command":%s}}' "$(printf '%s' "$cmd" | jq -Rs .)")

  if [ -n "$pathov" ]; then
    out=$(cd "$dir" && printf '%s' "$payload" | env -i PATH="$pathov" HOME="$HOME" bash "$GUARD" 2>/dev/null)
  else
    out=$(cd "$dir" && printf '%s' "$payload" | bash "$GUARD" 2>/dev/null)
  fi

  # §18a (f): eine kaputte oder leere Ausgabe darf NICHT als "falsche Erwartung"
  # durchgehen. Sie bekommt einen eigenen roten Ausgang, sonst vergliche man
  # Leerstring gegen Erwartung und die Meldung zeigte in die falsche Richtung.
  if ! printf '%s' "$out" | jq -e . >/dev/null 2>&1; then
    ko "[$label] Guard lieferte KEIN valides JSON — $cmd"
    return
  fi
  got=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // "FEHLT"')
  case "$got" in
    allow|deny) ;;
    *) ko "[$label] Entscheidung ist weder allow noch deny (bekam '$got') — $cmd"; return ;;
  esac

  if [ "$got" = "$want" ]; then
    ok "[$label] $got — $cmd"
  else
    ko "[$label] erwartet $want, bekam $got — $cmd"
  fi
}

# =============================================================================
sec "A · Freigaben"
# =============================================================================
check no-git        "$TMP/feature" allow "ls -la"
check no-push       "$TMP/feature" allow "git status --short"
check no-push       "$TMP/feature" allow "cd /somewhere/else && git status"
check no-push       "$TMP/feature" allow 'git commit -m "Text ueber $() und Backticks"'
check feature-push  "$TMP/feature" allow "git push"
check feature-push  "$TMP/feature" allow "git push origin feature/x"
check feature-push  "$TMP/feature" allow "git push -u origin feature/x"

# =============================================================================
sec "B · Ablehnungen — Ziel explizit genannt"
# =============================================================================
check protected-named "$TMP/feature" deny "git push origin main"
check protected-named "$TMP/feature" deny "git push -u origin main"
check protected-named "$TMP/feature" deny "git push --force origin main"
check protected-named "$TMP/feature" deny "git push origin HEAD:master"
check refspec         "$TMP/feature" deny "git push origin HEAD:release"

# =============================================================================
sec "C · Ablehnungen — Ziel verdeckt"
# =============================================================================
check all-mirror      "$TMP/feature" deny "git push --all"
check all-mirror      "$TMP/feature" deny "git push --mirror"
check cd-in-push      "$TMP/feature" deny "cd /tmp/other && git push"
check cd-in-push      "$TMP/feature" deny "git -C /tmp/x push"
check indirect-push   "$TMP/feature" deny 'bash -c "git push origin main"'
check indirect-push   "$TMP/feature" deny 'git push origin $(echo main)'
check indirect-subcmd "$TMP/feature" deny 'git $(echo push) origin main'
check alias-push      "$TMP/alias"   deny "git p origin whatever"

# =============================================================================
sec "C2 · Verengung 24.08. — Kommandostruktur statt Kommandotext"
# =============================================================================
# Sieben Fehlalarme zwischen dem 21. und 24.08., alle ohne einen einzigen Push.
# Der Guard sah das Wort `push` im TEXT und liess danach die Zielpruefungen ueber
# das ganze Kommando laufen. Seit der Verengung muss `push` SUBKOMMANDO sein, und
# die Zielpruefungen sehen nur das Push-SEGMENT.
#
# ⚠️ Diese Gruppe ist die eine Haelfte der Abnahme. Die andere steht in B, C und
# C3: eine Verengung, die auch die mitnimmt, hat den Guard aufgemacht statt
# verbessert.

# `push` als Fliesstext in einer Commit-Message. Frueher am Refspec-`:`-Zweig
# gescheitert, weil "feat:" einen Doppelpunkt enthaelt.
check text-not-cmd "$TMP/feature" allow 'git commit -m "feat: push notification handler"'
check text-not-cmd "$TMP/feature" allow 'git commit -m "docs: erklaert warum git push abgelehnt wird"'

# Substitution IN einer Commit-Message ist ein Wert, kein ausgefuehrtes Kommando.
check text-not-cmd "$TMP/feature" allow 'git commit -m "fix: $(date) und push"'

# Heredoc: der Rumpf ist Text, der wie ein Kommando aussieht.
#
# ⚠️ EHRLICH GELESEN: dieser Fall besteht NICHT, weil Heredoc-Rueempfe
# ausgeschlossen wuerden — sie werden es nicht (das hiesse Begrenzer parsen, und
# ein falsch erkannter Begrenzer verschluckt einen ECHTEN Push nach dem Heredoc).
# Er besteht, weil das Fixture auf einem Feature-Branch steht und der Rumpf
# keinen geschuetzten Branch nennt. Auf `main` oder mit `origin main` im Rumpf
# wird weiterhin abgelehnt — siehe den Gegenfall in C3.
check heredoc-body "$TMP/feature" allow 'cat > x.sh <<EOF
git push origin lovable
EOF'

# Ein echter Push, aber der geschuetzte Name steht in einem ANDEREN Segment.
# Das ist der Fall, den "push muss Subkommando sein" allein NICHT loest: hier IST
# push das Subkommando. Erst die Segment-Isolierung macht `origin/main` in der
# Checkout-Basis unsichtbar.
check segment-isolation "$TMP/feature" allow 'git checkout -b tmp/x origin/main && git push origin tmp/x'
check segment-isolation "$TMP/feature" allow 'git fetch origin main && git push origin feature/x'
check segment-isolation "$TMP/feature" allow 'git log origin/main..HEAD && git push'

# =============================================================================
sec "C3 · Was die Verengung NICHT mitnehmen darf"
# =============================================================================
# Erfolgsfaelle, keine Fehlerfaelle. Wer sie beim naechsten Aufraeumen
# "mitrepariert", hat den Guard geoeffnet.

# Ausfuehrende Indirektion: der Segmentierer sieht in die Zeichenkette nicht
# hinein. `bash -c "git push origin main"` hat als erstes Wort `bash` — fuer eine
# reine Subkommando-Erkennung also kein Push, und trotzdem landet er auf main.
#
# ⚠️ Genau dieses Loch hat die erste Fassung der Verengung aufgerissen; gefangen
# hat es der bestehende Fall [indirect-push] in C. Deshalb steht hier eine
# ausdrueckliche Erinnerung daneben.
check exec-indirection "$TMP/feature" deny 'eval "git push origin main"'
check exec-indirection "$TMP/feature" deny 'echo x | xargs -I{} git push origin main'

# Der geschuetzte Name steht IM Push-Segment — Isolierung darf ihn nicht
# unsichtbar machen.
check segment-isolation "$TMP/feature" deny 'git status && git push origin main'
check segment-isolation "$TMP/feature" deny 'git add -A; git push origin main'

# Heredoc-Gegenfall: nennt der Rumpf einen geschuetzten Branch, wird abgelehnt.
# Das belegt, dass der Rumpf NICHT ausgeschlossen ist — die Grenze aus dem
# Guard-Kopf, hier als Testfall statt als Behauptung.
check heredoc-body "$TMP/feature" deny 'cat > x.sh <<EOF
git push origin main
EOF'

# B-Faelle: Push ins Nachbar-Repo. Der Guard kann das Ziel nicht bestimmen und
# lehnt zu Recht ab — er wuerde sonst symbolic-ref und PROTECTED des FALSCHEN
# Repos pruefen und mit gruenem Ergebnis danebenliegen. Beantwortet wird das
# organisatorisch (AGENTS.md: ein CC-Lauf, ein Repo), nicht technisch.
check neighbour-repo "$TMP/feature" deny "cd $TMP/onmain && git push"
check neighbour-repo "$TMP/feature" deny "git -C $TMP/onmain push"

# ⚠️ BEWUSST BEIBEHALTENER FEHLALARM, kein Versehen.
#
# `git push origin feature/x` von `main` aus geht NICHT nach main — das Ziel ist
# explizit genannt. Der Guard lehnt trotzdem ab, weil die HEAD-Pruefung am Ende
# auch dann laeuft, wenn ein explizites, unverdaechtiges Ziel dasteht.
#
# Das bleibt so. Die HEAD-Pruefung faengt den haeufigsten echten Unfall — den
# blanken `git push` von main —, und eine Ausnahme fuer explizite Ziele kostet
# mehr, als der seltene Fall wert ist. Der Ausweg ist trivial: erst auf den
# Feature-Branch wechseln, dann pushen.
#
# Der Fall steht hier, damit eine spaetere Lockerung ROT wird und eine
# Entscheidung erzwingt, statt als Aufraeumen durchzugehen.
check head-protected-strict "$TMP/onmain" deny "git push origin feature/x"

# =============================================================================
sec "D · Ablehnungen — aus dem Repo-Zustand"
# =============================================================================
check branch-protected "$TMP/onmain" deny "git push"
check branch-unknown   "$TMP/detach" deny "git push"

# =============================================================================
sec "E · Fehlendes jq"
# =============================================================================
# Der Guard prueft auf jq und lehnt ab, wenn es fehlt. Diese Ablehnung muss
# VALIDES JSON sein — sonst ist unklar, wie der Harness sie liest, und der
# fail-closed-Zweig ist im schlechtesten Fall fail-open.
check jq-missing "$TMP/feature" deny "git push origin main" "$NOJQ"

# =============================================================================
sec "E2 · Lange Kommandos"
# =============================================================================
# Die Entscheidung haengt nicht von der Laenge des Kommandos ab. Geprueft bei
# 54 KB und 108 KB, mit zwei Formen von Fuellung: viele kurze Zeilen und eine
# einzige lange.
#
# Eigener Helfer statt check(): der druckt das ganze Kommando in die Meldung.
#
# ⚠️ DIE DAUER GEHOERT DAZU. .claude/settings.json gibt dem Hook 10 s.
fuellung(){ # fuellung <zeilen|zeile> <bytes>
  if [ "$1" = zeilen ]; then
    awk -v n="$2" 'BEGIN { z = "# fuellzeile fuellzeile fuellzeile\n"; for (i = 0; i < n; i += length(z)) printf "%s", z }'
  else
    awk -v n="$2" 'BEGIN { printf "# "; for (i = 2; i < n; i++) printf "x" }'
  fi
}
lang(){ # lang <deny|kein-deny> <kommando> <zeilen|zeile> <kb> <wiederholungen>
  local want="$1" cmd="$2" form="$3" kb="$4" n="$5" i out rc got falsch=0 t0 dauer
  { printf '%s\n' "$cmd"; fuellung "$form" $((kb * 1000)); } \
    | jq -Rsc '{tool_name:"Bash",tool_input:{command:.}}' > "$TMP/lang.json"
  if [ "$(wc -c < "$TMP/lang.json")" -lt $((kb * 1000)) ]; then
    ko "[lang] Testdaten zu kurz, der Fall $kb KB misst nichts — $cmd"; return
  fi
  t0=$SECONDS
  for ((i = 0; i < n; i++)); do
    out=$(cd "$TMP/feature" && bash "$GUARD" < "$TMP/lang.json" 2>/dev/null); rc=$?
    case "$out" in *'"permissionDecision":"deny"'*) got=deny ;; *) got=kein-deny ;; esac
    { [ "$rc" -eq 0 ] && [ "$got" = "$want" ]; } || falsch=$((falsch + 1))
  done
  dauer=$(( (SECONDS - t0) / n ))
  if [ "$falsch" -gt 0 ]; then
    ko "[lang] $falsch von $n nicht '$want' bei $kb KB ($form) — $cmd"
  elif [ "$dauer" -ge 5 ]; then
    ko "[lang] $dauer s je Aufruf bei $kb KB ($form), der Hook hat 10 s — $cmd"
  else
    ok "[lang] $n von $n $want bei $kb KB ($form) — $cmd"
  fi
}
for form in zeilen zeile; do
  for kb in 54 108; do
    lang deny "git push origin main"           "$form" "$kb" 5
    lang deny 'bash -c "git push origin main"' "$form" "$kb" 5
    # GEGENRICHTUNG: Laenge allein ist kein Ablehnungsgrund.
    lang kein-deny "git push origin feature/x" "$form" "$kb" 3
  done
done

# =============================================================================
sec "E3 · Ein Vorbefehl scheitert"
# =============================================================================
# Ein Fehler beim Lesen oder Zerlegen ist kein "kein Treffer". Jeder Fall muss
# mit einer Ablehnung in gueltigem JSON und Exit 0 enden.
#
# roh <name> <deny|kein-deny> <repo-dir> <stdin> [pathoverride]
roh(){
  local name="$1" want="$2" dir="$3" ein="$4" pfad="${5:-$PATH}" out rc got=kein-deny
  out=$(cd "$dir" && PATH="$pfad" "$BASH" "$GUARD" < "$ein" 2>/dev/null); rc=$?
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$out" 2>/dev/null)" = deny ] && got=deny
  if [ "$rc" -eq 0 ] && [ "$got" = "$want" ]; then ok "[vorbefehl] $name: $got"
  else ko "[vorbefehl] $name: erwartet $want, bekam $got (Exit $rc)"; fi
}
ereignis(){ jq -nc --arg c "$1" '{tool_name:"Bash",tool_input:{command:$c}}'; }

ereignis "git push origin main" > "$TMP/gut.json"
head -c 60 "$TMP/gut.json"      > "$TMP/halb.json"
: > "$TMP/leer.json"
echo '{"tool_name":"Bash","tool_input":{}}' > "$TMP/ohne.json"
roh "Event ist abgeschnitten"          deny "$TMP/feature" "$TMP/halb.json"
roh "Event ist leer"                   deny "$TMP/feature" "$TMP/leer.json"
roh "Event ohne command"               deny "$TMP/feature" "$TMP/ohne.json"
# Ein Verzeichnis als Eingabe: `cat` scheitert beim Lesen.
roh "Einlesen scheitert"               deny "$TMP/feature" "$TMP"
# `cat` gibt etwas Lesbares aus und bricht dann ab: es fehlt womoeglich ein Teil.
mkdir -p "$TMP/cat-kaputt"
printf '#!/bin/sh\necho %s\nexit 1\n' "'$(ereignis "ls -l")'" > "$TMP/cat-kaputt/cat"; chmod +x "$TMP/cat-kaputt/cat"
roh "Einlesen bricht mittendrin ab"    deny "$TMP/feature" "$TMP/gut.json" "$TMP/cat-kaputt:$PATH"

# jq ist da, bricht aber ab, ohne etwas auszugeben.
mkdir -p "$TMP/jq-kaputt"
printf '#!/bin/sh\nexit 5\n' > "$TMP/jq-kaputt/jq"; chmod +x "$TMP/jq-kaputt/jq"
roh "jq bricht ab"                     deny "$TMP/feature" "$TMP/gut.json" "$TMP/jq-kaputt:$PATH"

# Die Alias-Pruefung liest die git-Konfiguration.
mkrepo "$TMP/cfg" "feature/x"; echo '[kaputt' >> "$TMP/cfg/.git/config"
ereignis "git p" > "$TMP/alias.json"
roh "git-Konfiguration nicht lesbar"   deny "$TMP/cfg" "$TMP/alias.json"

# Lange Kommandos legt bash fuer das Zerlegen in eine temporaere Datei. Hier darf
# keine Datei wachsen; XFSZ ignoriert, damit das Schreiben scheitert statt zu toeten.
{ echo "git push origin main"; fuellung zeilen 108000; } \
  | jq -Rsc '{tool_name:"Bash",tool_input:{command:.}}' > "$TMP/lang.json"
klein(){ # klein <name> <deny|kein-deny> <repo-dir> <stdin>
  local name="$1" want="$2" dir="$3" ein="$4" out rc got=kein-deny
  out=$(trap '' XFSZ; ulimit -f 0; cd "$dir" && bash "$GUARD" < "$ein" 2>/dev/null); rc=$?
  case "$out" in *'"permissionDecision":"deny"'*) got=deny ;; esac
  if [ "$rc" -eq 0 ] && [ "$got" = "$want" ]; then ok "[vorbefehl] $name: $got"
  else ko "[vorbefehl] $name: erwartet $want, bekam $got (Exit $rc)"; fi
}
klein "Zerlegen scheitert"             deny "$TMP/feature" "$TMP/lang.json"

# Dasselbe fuer die Alias-Liste: 200 KB, und `p` zeigt auf push.
mkrepo "$TMP/aliase" "feature/x"
{ printf '[alias]\n\tp = push\n\tlang = "'; head -c 200000 /dev/zero | tr '\0' a; printf '"\n'; } >> "$TMP/aliase/.git/config"
N_ALIAS=$(git -C "$TMP/aliase" config --get-regexp '^alias\.' | wc -c)
if [ "$N_ALIAS" -ge 200000 ]; then
  klein "Zerlegen der Alias-Liste scheitert" deny "$TMP/aliase" "$TMP/alias.json"
else
  ko "[vorbefehl] Alias-Liste zu kurz ($N_ALIAS Byte), der Fall misst nichts"
fi

# GEGENRICHTUNG: ein lesbares Event wird deshalb nicht abgelehnt.
ereignis ""      > "$TMP/still1.json"
ereignis "ls -l" > "$TMP/still2.json"
roh "leeres Kommando"                  kein-deny "$TMP/feature" "$TMP/still1.json"
roh "ohne git, Konfiguration kaputt"   kein-deny "$TMP/cfg"     "$TMP/still2.json"
ereignis "git status" > "$TMP/still3.json"
roh "git ohne Alias"                   kein-deny "$TMP/feature" "$TMP/still3.json"
roh "lange Alias-Liste, Alias auf push" deny     "$TMP/aliase"  "$TMP/alias.json"
roh "lange Alias-Liste, kein Push"     kein-deny "$TMP/aliase"  "$TMP/still3.json"
klein "kurzes Kommando, nichts darf wachsen" kein-deny "$TMP/feature" "$TMP/still3.json"

# =============================================================================
sec "F · Selbstpruefung des Tests"
# =============================================================================
# §18a (a): eine leere Fallliste bestuende jede Pruefung.
N_CASES=$((PASS + FAIL))
if [ "$N_CASES" -gt 0 ]; then
  ok "Fallliste nicht leer ($N_CASES Faelle)"
else
  ko "Fallliste ist leer — dieser Test prueft nichts"
fi

# Vollstaendigkeit statt Menge: der Guard hat 13 Entscheidungspunkte, und jeder
# muss mindestens einmal getroffen werden. Ohne das faellt beim Loeschen von
# Faellen die Abdeckung, ohne dass etwas rot wird.
EXPECTED_LABELS="no-git no-push feature-push protected-named refspec all-mirror cd-in-push indirect-push indirect-subcmd alias-push branch-protected branch-unknown jq-missing"
MISSING=""
for l in $EXPECTED_LABELS; do
  case " $COVERED " in *" $l "*) ;; *) MISSING="$MISSING $l" ;; esac
done
if [ -z "$MISSING" ]; then
  ok "Alle 13 Entscheidungszweige abgedeckt"
else
  ko "Nicht abgedeckte Zweige:$MISSING"
fi

# Ein Guard, der IMMER dasselbe sagt, bestuende eine getrimmte Liste. Beide
# Ausgaenge muessen im selben Lauf vorgekommen sein.
SAW_ALLOW=0; SAW_DENY=0
case " $COVERED " in *" feature-push "*) SAW_ALLOW=1 ;; esac
case " $COVERED " in *" protected-named "*) SAW_DENY=1 ;; esac
if [ "$SAW_ALLOW" -eq 1 ] && [ "$SAW_DENY" -eq 1 ]; then
  ok "Beide Ausgaenge im selben Lauf beobachtet"
else
  ko "Nur ein Ausgang beobachtet — ein Guard, der immer dasselbe sagt, waere ununterscheidbar"
fi

printf '\n\033[1mErgebnis: %d grün, %d rot\033[0m\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
