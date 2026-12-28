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
adb shell appops set $P SYSTEM_ALERT_WINDOW allow
adb shell locksettings set-pin 1234
adb shell am start -W -n $P/.CoachActivity --es essai 1; sleep 2
adb shell input keyevent POWER; sleep 2; adb shell input keyevent WAKEUP; sleep 2; shot 1-verrouille
tapon Décrocher; sleep 2; shot 2-code
adb shell input text 1234; adb shell input keyevent ENTER; sleep 1; shot 3-decroche; sleep 9; shot 4-apres
adb shell dumpsys window | grep -i "mCurrentFocus\|isKeyguardShowing\|mShowingLockscreen" | head > ecrans/etat.txt
adb logcat -d -b crash > ecrans/crash.txt; adb logcat -d | grep -i "AndroidRuntime\|$P" | tail -60 > ecrans/log.txt; true
