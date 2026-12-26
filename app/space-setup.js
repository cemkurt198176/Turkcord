import { t, getLanguage } from './i18n.js';
import { el, glyph, modal, textButton } from './ui.js';
import { emblems, emblemImage } from './brand.js';
import { getProfile, listServers, saveServers } from './state.js';
import { getSocialService } from './social-service.mjs';
import { spaceTemplates } from './space-templates.js';
import { setRoomChoice } from './embedded-peers.js';
import { isSpaceLink } from './peer-links.mjs';
import { readSpaceIcon } from './space-icon.mjs';
import { confirmAction } from './action-feedback.js';

export function openSpaceSetup(onCreated) {
  if (document.querySelector('.space-setup')) return;
  const dialog = modal(t('Bir Sunucu Oluştur'));
  dialog.box.classList.add('space-setup');
  let template = 'custom',
    audience = '',
    name = '',
    emblem = 'variation1',
    icon = '',
    ticket = 0;
  const button = (key, title, handler, cls = '') => {
    const b = textButton(title, handler, cls);
    b.dataset.space = key;
    return b;
  };
  function page(title, description) {
    ++ticket;
    dialog.body.replaceChildren();
    dialog.body.scrollTop = 0;
    dialog.box.querySelector('h2').textContent = title;
    dialog.box.setAttribute('aria-label', title);
    if (description) dialog.body.append(el('p', 'space-description', description));
  }
  function choice(key, title, mark, handler, parent = dialog.body) {
    const b = button(key, title, handler, 'space-choice');
    b.prepend(glyph(mark, 21));
    if (parent === dialog.body) b.append(glyph('chevron-right', 17));
    parent.append(b);
  }
  function previous(handler, label = t('Geri')) {
    return button('back', label, handler, 'space-back');
  }
  function selectTemplate() {
    page(t('Sunucu oluştur'), t('Sıfırdan başla veya hazır kanalları olan bir şablon seç.'));
    const choose = (t) => {
      template = t.id;
      selectAudience();
    };
    const [own, ...presets] = spaceTemplates;
    choice(own.id, t(own.name), own.icon, () => choose(own));
    const choices = el('div', 'space-templates');
    dialog.body.append(el('h3', '', t('Şablonlar')), choices);
    for (const preset of presets) choice(preset.id, t(preset.name), preset.icon, () => choose(preset), choices);
    dialog.body.append(el('h3', '', t('Davet bağlantın var mı?')));
    choice('join', t('Bir sunucuya katıl'), 'users', join);
    dialog.body.append(button('defer', t('Şimdilik geç'), dialog.close, 'space-back'));
    dialog.body.querySelector('button').focus();
  }
  function selectAudience() {
    page(t('Sunucun kimler için?'), t('Sunucunu nasıl kullanacağını seçebilirsin.'));
    const choose = (value) => {
      audience = value;
      customize();
    };
    choice('community-audience', t('Bir kulüp veya topluluk için'), 'house', () => choose('community'));
    choice('friends-audience', t('Ben ve arkadaşlarım için'), 'users', () => choose('friends'));
    dialog.body.append(
      button('skip-audience', t('Bu soruyu geç'), () => choose('unspecified'), 'space-back'),
      previous(selectTemplate)
    );
    dialog.body.querySelector('button').focus();
  }
  function customize() {
    page(t('Sunucunu Özelleştir'), t('Sunucuna bir ad ver ve bir simge seç.'));
    const form = el('form'),
      status = el('p', 'space-error'),
      label = el('label', '', t('Sunucu adı')),
      input = el('input');
    const upload = el('input', 'space-file'),
      picker = el('fieldset', 'emblem-picker'),
      preview = el('span', 'space-preview');
    const pick = button('upload', t('Simge yükle'), () => upload.click(), 'space-upload');
    let loading = false;
    const updatePreview = () => {
      preview.replaceChildren();
      if (icon) {
        const img = el('img');
        img.src = icon;
        img.alt = '';
        preview.append(img);
      } else if (emblem) preview.append(emblemImage(emblem));
      else preview.textContent = (input.value || 'Aa').slice(0, 2).toLocaleUpperCase(getLanguage());
    };
    status.setAttribute('role', 'alert');
    input.name = 'name';
    input.maxLength = 100;
    input.required = true;
    input.placeholder = getProfile().name ? t('{name} adlı kullanıcının sunucusu', { name: getProfile().name }) : t('Sunucum');
    input.value = name;
    input.oninput = () => {
      name = input.value;
      updatePreview();
    };
    label.append(input);
    upload.type = 'file';
    upload.hidden = true;
    upload.accept = 'image/png,image/jpeg,image/webp,image/gif';
    upload.setAttribute('aria-label', t('Simge dosyası'));
    pick.prepend(preview);
    picker.append(el('legend', '', t('Sunucu simgesi')));
    for (const [title, mark] of [[t('Baş harfler'), ''], ...emblems.slice(1)]) {
      const row = el('label', 'emblem-choice'),
        radio = el('input');
      radio.type = 'radio';
      radio.name = 'emblem';
      radio.value = mark;
      radio.checked = !icon && mark === emblem;
      radio.setAttribute('aria-label', title);
      row.title = title;
      radio.onchange = () => {
        ++ticket;
        icon = '';
        emblem = mark;
        loading = false;
        save.disabled = false;
        updatePreview();
        status.textContent = '';
      };
      row.append(radio, mark ? emblemImage(mark) : el('span', '', 'Aa'));
      picker.append(row);
    }
    const footer = el('footer'),
      save = button('create', t('Oluştur'), () => {}, 'primary');
    save.type = 'submit';
    footer.append(previous(selectAudience), save);
    upload.onchange = async () => {
      const file = upload.files[0];
      if (!file) return;
      const active = ++ticket;
      loading = true;
      save.disabled = true;
      status.textContent = '';
      try {
        const data = await readSpaceIcon(file);
        if (active !== ticket) return;
        icon = data;
        emblem = '';
        picker.querySelectorAll('input').forEach((r) => (r.checked = false));
        updatePreview();
      } catch (error) {
        if (active === ticket) status.textContent = error.message;
      } finally {
        if (active === ticket) {
          loading = false;
          save.disabled = false;
        }
        upload.value = '';
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      if (loading) return;
      const title = input.value.trim();
      if (!title) {
        input.setCustomValidity(t('Bir sunucu adı gir.'));
        input.reportValidity();
        input.setCustomValidity('');
        return;
      }
      const room = {
        id: crypto.randomUUID(),
        name: title,
        color: '#583739',
        icon,
        emblem,
        templateId: template,
        audience,
      };
      try {
        saveServers([...listServers(), room]);
      } catch {
        status.textContent = t('Sunucu kaydedilemedi. Depolama alanını veya simge boyutunu kontrol et.');
        return;
      }
      dialog.close();
      onCreated(room.id);
      confirmAction();
    };
    form.append(pick, upload, label, picker, status, footer);
    dialog.body.append(form);
    updatePreview();
    input.focus();
  }
  function join() {
    page(t('Bir Sunucuya Katıl'), t('Katılmak istediğin sunucunun davet kodunu gir.'));
    const form = el('form'),
      field = el('label', '', t('Davet kodu')),
      code = el('input'),
      status = el('p', 'space-error'),
      footer = el('footer');
    code.name = 'code';
    code.required = true;
    code.autocomplete = 'off';
    code.maxLength = 360000;
    field.append(code);
    status.setAttribute('role', 'alert');
    const submit = button('request-join', t('Sunucuya Katıl'), () => {}, 'primary');
    submit.type = 'submit';
    footer.append(previous(selectTemplate), submit);
    form.append(field, status, footer);
    dialog.body.append(form);
    code.focus();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      const link = code.value.trim();
      try {
        if (isSpaceLink(link)) {
          submit.disabled = true;
          const joinedId = await setRoomChoice(link, true);
          dialog.close();
          onCreated(joinedId);
          confirmAction();
          return;
        }
        getSocialService().queueJoin(link);
      } catch (error) {
        submit.disabled = false;
        status.textContent = error.message;
        return;
      }
      page(
        t('Davet kodu kaydedildi'),
        t('Bu eski biçimdeki kodu doğrulamak için bir dizin hizmeti gerekir. Eş ağı için arkadaşından Turkcord davet bağlantısını iste.')
      );
      const done = button('done', t('Tamam'), dialog.close, 'primary');
      dialog.body.append(done);
      done.focus();
    };
  }
  selectTemplate();
}
