// Патчит сгенерированный Capacitor-проект Android: edge-to-edge, вырез камеры
// и immersive-режим со свайпом для шторки уведомлений.
// Запуск: node scripts/patch-android.js (после npx cap add/sync android)
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const configPath = path.join(root, 'capacitor.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const appId = config.appId || 'ru.chitalca.app';
const activityPath = path.join(root, 'android', 'app', 'src', 'main', 'java', ...appId.split('.'), 'MainActivity.java');

if (!fs.existsSync(activityPath)) {
  console.error(`patch-android: MainActivity.java не найден: ${activityPath}`);
  console.error('Сначала выполните: npx cap add android && npx cap sync android');
  process.exit(1);
}

const source = `package ${appId};

import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Draw edge-to-edge, including the status bar, navigation bar and display cutout.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);

        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        getWindow().setAttributes(attributes);

        // Hidden system bars are shown transiently by a top-edge swipe,
        // so the notification shade remains reachable.
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }
}
`;

fs.writeFileSync(activityPath, source, 'utf8');
console.log(`patched: ${activityPath}`);
