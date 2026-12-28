mkdir -p ecrans; P=fr.memoire.compagnon
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell pm grant $P android.permission.RECORD_AUDIO
adb logcat -c
shot(){ adb exec-out screencap -p > ecrans/$1.png; }
tapon(){ adb shell uiautomator dump /sdcard/u.xml >/dev/null; adb pull /sdcard/u.xml u.xml >/dev/null; python3 - "$1" <<'PY' > xy
import re,sys
s=open('u.xml',encoding='utf8').read()
for m in re.finditer(r'<node [^>]*>',s):
    n=m.group(0)
    if f'text="{sys.argv[1]}"' in n or f'content-desc="{sys.argv[1]}"' in n:
        a=list(map(int,re.findall(r'\d+',re.search(r'bounds="([^"]*)"',n).group(1)))); print((a[0]+a[2])//2,(a[1]+a[3])//2); break
PY
echo "$1: $(cat xy)"; [ -s xy ] && adb shell input tap $(cat xy); }
adb shell am start -W -n $P/.CoachActivity; sleep 8; shot 1-maintenant
tapon Repousser; sleep 2; shot 2-repousser
adb shell cmd statusbar expand-notifications; sleep 3; shot 3-volet; adb shell cmd statusbar collapse; sleep 1
tapon "Dicter une note"; sleep 3; shot 4-voix; sleep 8; shot 5-voix-fin
adb shell input keyevent BACK; sleep 1; adb shell am start -W -n $P/.CoachActivity; sleep 2
tapon Réglages; sleep 2; shot 6-reglages
tapon "Relier et autorisations"; sleep 2; shot 7-relier
adb shell input keyevent BACK; adb shell input keyevent BACK; adb shell cmd uimode night yes; sleep 3; adb shell am start -W -n $P/.CoachActivity; sleep 3; shot 8-sombre
adb logcat -d -b crash > ecrans/crash.txt; adb logcat -d | grep -i "AndroidRuntime\|$P" | tail -60 > ecrans/log.txt; true
