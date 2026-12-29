import { mount } from 'svelte'

import '@fontsource/archivo/400.css'
import '@fontsource/archivo/500.css'
import '@fontsource/archivo/600.css'
import '@fontsource/archivo/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import './lib/tokens.css'

import App from './App.svelte'
import { followAppearance } from './lib/appearance'
import { installGlobalErrorHandlers } from './lib/stores/runtime-errors'

// Installed BEFORE the mount, deliberately: `initSettings()` and the other `void`-ed promises in
// App's onMount fire immediately, and a rejection from one of them during startup is exactly the
// kind of silent failure this exists to surface. Nothing tears it down. The renderer only stops
// listening when the window goes away and takes the listener with it.
installGlobalErrorHandlers()

// Before the mount as well, and in the same task: the theme remembered from the last session
// goes on the root before there is an app to draw, so the first frame with anything in it is
// already in the right palette. The settings store takes over once it has loaded.
followAppearance()

const app = mount(App, {
  target: document.getElementById('app')!
})

export default app
