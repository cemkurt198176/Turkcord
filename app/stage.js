import { t } from './i18n.js';
import { el, avatar, textButton, action, modal } from './ui.js';
import { getSocialService } from './social-service.mjs';
import { getProfile } from './state.js';
import { serverCan } from './server-policy.js';

export function renderStage(
  call,
  onRole,
  refresh,
  peers,
  focusPerson,
  openMenu,
  { canInvite = () => false, invite = () => {} } = {}
) {
  const svc = getSocialService(),
    room = svc.read().serverInfo[call.info.serverId],
    key = call.info.id;
  const roomId = call.info.serverId;
  const allowed = () => serverCan(svc.read().serverInfo[roomId], 'me', 'moderate', key);
  const stage = room.stages?.[key] || {},
    topic = stage.topic || call.info.name;
  const root = el('section', 'stage-room'),
    head = el('header'),
    info = el('div');
  info.append(el('small', '', 'SAHNE'), el('h2', '', topic));
  function editTopic() {
    const m = modal(t('Sahne konusunu düzenle')),
      form = el('form'),
      input = el('input');
    input.value = topic;
    input.required = true;
    input.maxLength = 120;
    input.setAttribute('aria-label', t('Sahne konusu'));
    const save = textButton(t('Kaydet'), () => {}, 'primary');
    save.type = 'submit';
    form.append(input, save);
    m.body.append(form);
    input.select();
    form.onsubmit = (e) => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title || !allowed() || call.info?.id !== key || call.info?.serverId !== roomId) return;
      svc.change((s) => {
        const r = s.serverInfo[roomId];
        (r.stages ??= {})[key] = { topic: title };
      });
      m.close();
      refresh();
    };
  }
  head.append(info);
  if (allowed()) head.append(action(t('Sahne konusunu düzenle'), 'pencil', editTopic));
  root.append(head);
  const people = [
    {
      name: getProfile().name,
      self: true,
      id: 'self',
      speaker: call.stageSpeaker,
      connected: true,
      muted: call.muted || call.deaf || !call.mic,
      deaf: call.deaf,
    },
    ...peers.map((p) => ({
      name: p.name,
      id: p.id,
      speaker: p.stageSpeaker,
      connected: p.connected,
      muted: p.muted,
      deaf: p.deaf,
    })),
  ];
  for (const [role, title] of [
    [true, t('Konuşmacılar')],
    [false, t('Dinleyiciler')],
    [undefined, t('Diğer katılımcılar')],
  ]) {
    const group = people.filter((p) => p.speaker === role);
    if (role === undefined && !group.length) continue;
    root.append(el('h3', '', title + ' — ' + group.length));
    const list = el('div', 'stage-people');
    for (const p of group) {
      const b = el('button', 'stage-person');
      b.type = 'button';
      b.dataset.key = p.id;
      b.dataset.callConnected = String(Boolean(p.connected));
      b.dataset.callMuted = String(Boolean(p.muted));
      b.dataset.callDeaf = String(Boolean(p.deaf));
      b.append(
        avatar(p.self ? getProfile() : { name: p.name, color: '#576b95' }),
        el('span', '', p.name + (p.self ? ' (sen)' : p.connected ? '' : ` ${t('· Bağlanıyor…')}`))
      );
      b.onclick = () => {
        const m = modal(p.name);
        m.body.append(
          textButton(t('Odaklan'), () => {
            m.close();
            focusPerson(p.id + ':camera');
          })
        );
        if (p.self && (role || allowed()))
          m.body.append(
            textButton(
              role ? t('Dinleyici ol') : t('Söz al'),
              () => {
                m.close();
                onRole(!role);
              },
              'primary'
            )
          );
        if (!p.self && canInvite(p.id))
          m.body.append(
            textButton(
              t('Konuşmaya Davet Et'),
              async () => {
                try {
                  await invite(p.id);
                  m.close();
                } catch (error) {
                  m.body.append(el('p', '', error.message));
                }
              },
              'primary'
            )
          );
      };
      b.oncontextmenu = (e) => {
        e.preventDefault();
        openMenu?.(p.id + ':camera', b, { x: e.clientX, y: e.clientY });
      };
      b.onkeydown = (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          openMenu?.(p.id + ':camera', b);
        }
      };
      list.append(b);
    }
    root.append(list);
  }
  return root;
}
