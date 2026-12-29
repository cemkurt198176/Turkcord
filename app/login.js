import { getLanguage, languages, msg, setLanguage, t } from './i18n.js';
import { installButtonSounds } from './button-sounds.js';

const video = document.querySelector('#brand-video'),
  music = document.querySelector('#startup-music');
const motionToggle = document.querySelector('#motion-toggle'),
  musicToggle = document.querySelector('#music-toggle');
// The portable build can include a local intro. A source build works with
// just the still poster and hides controls for absent tracks.
video.addEventListener('error', () => {
  motionToggle.hidden = true;
});
music.addEventListener('error', () => {
  musicToggle.hidden = true;
});
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let windowVisible = false,
  lastVisibility = -1;
let motionEnabled = !reducedMotion.matches,
  muted = false,
  leaving = false;
try {
  muted = window.desktop.loginAudioMuted() ?? (localStorage.getItem('turkcord.login.audioMuted') === 'true');
} catch {}

let buttonSoundVolume = 0;
installButtonSounds(document, () => ({ muted, buttonSoundVolume }));
window.desktop
  .loginButtonVolume()
  .then((value) => {
    buttonSoundVolume = value;
  })
  .catch(() => {});

function mediaButton(button, on, title) {
  button.setAttribute('aria-pressed', String(on));
  button.title = title;
  button.setAttribute('aria-label', title);
}
function updateButtons() {
  const moving = motionEnabled && !video.paused,
    sounding = !music.muted && !music.paused;
  mediaButton(motionToggle, moving, moving ? t('Videoyu duraklat') : t('Videoyu oynat'));
  mediaButton(musicToggle, sounding, sounding ? t('Müziği sessize al') : t('Müziği aç'));
}
async function setMotion() {
  if (!motionEnabled || leaving || !windowVisible || document.hidden) {
    video.pause();
    updateButtons();
    return;
  }
  if (!video.hasAttribute('src')) video.src = 'assets/brand/login.webm';
  video.muted = true;
  try {
    await video.play();
  } catch {}
  updateButtons();
}
async function setMusic() {
  music.muted = muted;
  if (muted || leaving || !windowVisible || document.hidden) {
    music.pause();
    updateButtons();
    return;
  }
  try {
    await music.play();
  } catch {}
  updateButtons();
}
motionToggle.addEventListener('click', () => {
  motionEnabled = video.paused;
  void setMotion();
});
musicToggle.addEventListener('click', () => {
  muted = !music.muted && !music.paused;
  try {
    void window.desktop.setLoginAudioMuted(muted).catch(() => {});
  } catch {}
  void setMusic();
});
reducedMotion.addEventListener('change', () => {
  motionEnabled = !reducedMotion.matches;
  void setMotion();
});
for (const track of [music, video])
  for (const event of ['playing', 'pause', 'error']) track.addEventListener(event, updateButtons);
document.addEventListener('visibilitychange', () => {
  void setMotion();
  void setMusic();
});
function nativeVisibility(state) {
  if (leaving || state.revision < lastVisibility) return;
  lastVisibility = state.revision;
  windowVisible = state.visible;
  void setMotion();
  void setMusic();
}
const stopVisibility = window.desktop.onWindowVisibility(nativeVisibility);
void window.desktop
  .windowVisibility()
  .then(nativeVisibility)
  .catch(() => {});
window.addEventListener('pagehide', () => {
  leaving = true;
  stopVisibility();
  video.pause();
  music.pause();
});

const form = document.querySelector('form');
const controls = form.elements;
const savedUsername = document.querySelector('#saved-username');
savedUsername.onchange = () => { controls.username.value = savedUsername.value; };
const reveal = form.querySelector('.password-toggle');
function showPassword(visible) {
  controls.password.type = visible ? 'text' : 'password';
  reveal.setAttribute('aria-pressed', String(visible));
  reveal.title = visible ? t('Parolayı gizle') : t('Parolayı göster');
  reveal.setAttribute('aria-label', reveal.title);
}
reveal.onclick = () => showPassword(controls.password.type === 'password');
window.addEventListener('blur', () => showPassword(false));
const error = document.querySelector('#error');
const descriptions = {
  login: msg('Bu bilgisayardaki profiline kullanıcı adın ve parolanla gir.'),
  create:
    msg('Kullanıcı adın internet üzerinden bir kez doğrulanır. En az 10 karakterlik parolan bu cihazda saklanır.'),
  recover:
    msg('Eski kullanıcı adını, kimlik yedeğinin kurtarma kodunu ve yeni yerel parolanı gir. Ardından .pem yedeğini seç.'),
  upgrade:
    msg('Önceki profilini korumak için data/legacy-profile-setup.json dosyasındaki kurulum kodunu gir. Eski veriler bu parolalı profilde açılacak.'),
};
let mode,
  busy = false,
  catalog;
const language = document.querySelector('#gate-language');
for (const { code, name } of languages) language.add(new Option(name, code));
language.value = getLanguage();
language.onchange = () => setLanguage(language.value);
window.addEventListener('turkcord-language-change', () => {
  language.value = getLanguage();
  if (mode && !busy) select(mode, false);
  updateButtons();
  if (rememberHint) controls.remember.parentElement.title = t(rememberHint);
});
let rememberHint = '';
function select(next, reset = true) {
  mode = next;
  if (reset) {
    showPassword(false);
    form.reset();
    error.textContent = '';
  } else {
    showPassword(controls.password.type === 'text');
  }
  const creating = mode !== 'login',
    upgrading = mode === 'upgrade';
  const savedLogin = !creating && savedUsername.options.length > 0;
  savedUsername.hidden = !savedLogin;
  controls.username.hidden = savedLogin;
  if (savedLogin) controls.username.value = savedUsername.value;
  document.querySelector('#name-label').hidden = !creating;
  document.querySelector('#confirm-label').hidden = !creating;
  const recovering = mode === 'recover';
  document.querySelector('#code-label').hidden = !(upgrading || recovering);
  document.querySelector('#code-label span').textContent = recovering
    ? t('Kimlik yedeğinin kurtarma kodu')
    : t('Eski profilin kurulum kodu');
  controls.code.type = recovering ? 'password' : 'text';
  controls.name.required = creating;
  if (creating) {
    controls.username.pattern = '[a-z0-9._]{2,32}';
    controls.username.title = t('2–32 küçük harf, rakam, nokta veya alt çizgi');
  } else {
    controls.username.removeAttribute('pattern');
    controls.username.removeAttribute('title');
  }
  controls.confirmation.required = creating;
  controls.code.required = upgrading || recovering;
  controls.password.minLength = creating ? 10 : 1;
  controls.password.autocomplete = creating ? 'new-password' : 'current-password';
  document.querySelector('h1').textContent = {
    login: t('Oturum aç'),
    create: t('Yerel profil oluştur'),
    recover: t('Kimliğini geri yükle'),
    upgrade: t('Eski profili taşı'),
  }[mode];
  document.querySelector('#description').textContent = t(descriptions[mode]);
  document.querySelector('.primary').textContent = {
    login: t('Oturum Aç'),
    create: t('Profil Oluştur'),
    recover: t('Yedek dosyasını seç'),
    upgrade: t('Profili Taşı'),
  }[mode];
  for (const button of document.querySelectorAll('[data-mode]')) {
    const target = button.dataset.mode;
    button.hidden =
      target === mode ||
      (target === 'recover' && mode !== 'create') ||
      (target === 'upgrade' && (mode !== 'create' || !catalog.hasLegacy));
  }
  form.hidden = false;
  if (reset) controls[upgrading ? 'code' : creating ? 'name' : savedLogin ? 'password' : 'username'].focus();
}
for (const button of document.querySelectorAll('[data-window]'))
  button.onclick = () => window.desktop.windowAction(button.dataset.window);
for (const button of document.querySelectorAll('[data-mode]'))
  button.onclick = () => {
    if (!busy) select(button.dataset.mode);
  };
form.onsubmit = async (e) => {
  e.preventDefault();
  if (busy) return;
  if (mode !== 'login' && controls.password.value !== controls.confirmation.value) {
    error.textContent = t('Parolalar eşleşmiyor.');
    controls.confirmation.focus();
    return;
  }
  busy = true;
  language.disabled = true;
  showPassword(false);
  form.setAttribute('aria-busy', 'true');
  const submit = form.querySelector('button[type=submit]'),
    previous = submit.textContent;
  submit.disabled = true;
  reveal.disabled = true;
  submit.textContent =
    mode === 'create'
      ? t('Profil oluşturuluyor…')
      : mode === 'upgrade'
        ? t('Profil taşınıyor…')
        : t('Oturum açılıyor…');
  error.textContent = '';
  try {
    await window.desktop.openAccount({
      mode,
      remember: controls.remember.checked,
      name: controls.name.value,
      username: controls.username.value,
      password: controls.password.value,
      code: controls.code.value.trim(),
    });
    controls.password.value = '';
    controls.confirmation.value = '';
    controls.code.value = '';
  } catch (e) {
    error.textContent = t(String(e.message).split('Error: ').at(-1));
    controls.password.select();
  } finally {
    busy = false;
    language.disabled = false;
    form.setAttribute('aria-busy', 'false');
    submit.disabled = false;
    reveal.disabled = false;
    submit.textContent = previous;
  }
};
try {
  catalog = await window.desktop.accountStatus();
  for (const username of catalog.usernames ?? []) savedUsername.add(new Option(username, username));
  const protection = await window.desktop.rememberState();
  controls.remember.disabled = !protection.available;
  rememberHint = protection.available
    ? msg('Bu Windows kullanıcısı için sonraki açılışta oturumu geri yükle.')
    : msg('Windows oturum koruması kullanılamıyor.');
  controls.remember.parentElement.title = t(rememberHint);
  select('login');
} catch {
  document.querySelector('#description').textContent = t('Yerel profil dizini açılamadı.');
}
