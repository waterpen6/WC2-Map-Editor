import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import { initializeDesktopLogging } from "./services/desktop-logging";
import { initializePreferences } from "./services/preferences";
import { installRangeOutputEditing } from "./services/range-output-editing";
import "./styles/main.css";

initializePreferences();
installRangeOutputEditing();
const app = createApp(App);
initializeDesktopLogging(app);
app.use(createPinia()).mount("#app");
