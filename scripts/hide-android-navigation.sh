#!/usr/bin/env bash
# The Authorize footer sits on the three-button navigation bar. Gesture
# navigation and an immersive bar keep that control in the tappable area.
set -u
adb shell settings put global policy_control immersive.navigation='*' || true
adb shell settings put secure navigation_mode 2 || true
adb shell cmd overlay enable com.android.internal.systemui.navbar.gestural || true
adb shell cmd overlay disable com.android.internal.systemui.navbar.threebutton || true
echo "Android navigation bar set to gestural immersive mode."
