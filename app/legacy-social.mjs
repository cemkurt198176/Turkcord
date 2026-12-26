export const socialKey = 'signalhouse.social.v1';
const prefix = 'signalhouse.v1.';
const migrated = new WeakSet();

// Version-one templates used fixed identifiers. Real spaces and messages used UUIDs.
const spaceNames = new Map(
  Object.entries({
    studio: 'Oyun Atölyesi',
    atlas: 'Atlas Kulübü',
    garden: 'Gece Bahçesi',
    cove: 'Sessiz Koy',
    camera: 'Kadraj',
    score: 'Nota Odası',
    stage: 'Açık Sahne',
    lounge: 'Kafe',
    forge: 'Çizim Kulübü',
    orbit: 'Yörünge',
    pixel: 'Piksel Oyunları',
    craft: 'Tasarım',
    sound: 'Ses Tasarımı',
    books: 'Okuma Grubu',
  })
);
const oldChannels = new Map(
  Object.entries({
    genel: 'genel',
    oyunlar: 'oyunlar',
    muzik: 'müzik',
    atolye: 'atölye',
    duyurular: 'duyurular',
    yayin: 'Yayın Odası',
    salon: 'Salon',
    sahne: 'Açık Sahne',
  })
);
const actorColors = new Map(
  Object.entries({
    defne: '#bf777b',
    baris: '#747ebc',
    mira: '#548b7a',
    deniz: '#5f93bd',
    kivilcim: '#b8764c',
    ege: '#9d71aa',
    selin: '#6c998d',
    arda: '#756599',
    poyraz: '#847850',
    lale: '#9b5b79',
    toprak: '#517386',
  })
);

export function emptySocialState() {
  return {
    version: 2,
    people: {},
    relations: {},
    addressRequests: {},
    conversations: [],
    serverInfo: {},
    messages: {},
    drafts: {},
  };
}

function removeActors(state) {
  const fixtures = new Set(),
    names = new Set();
  for (const [id, person] of Object.entries(state.people)) {
    const invented = person.name === id && person.color === '#7887aa' && !person.peerId && !person.bio;
    const hook = id.startsWith('hook-') && !person.peerId && (person.bio || '').includes('entegrasyon');
    const shipped = actorColors.has(id) && actorColors.get(id) === person.color;
    if (person.peerId || (!invented && !hook && !shipped)) continue;
    if (invented && state.relations[id] === 'outgoing')
      state.addressRequests[id] = { username: id, note: state.requestNotes?.[id] || '', at: 0 };
    fixtures.add(id);
    names.add(person.name);
    for (const map of [state.people, state.relations, state.requestNotes, state.acceptedDMs])
      if (map) delete map[id];
  }
  for (const field of ['callHistory', 'messageRequests'])
    if (state[field]) state[field] = state[field].filter((entry) => !fixtures.has(entry.person));
  for (const scope of Object.keys(state.messages)) {
    const [, space, channel] = scope.split('/');
    const integrations = scope.startsWith('server/') ? state.serverInfo[space]?.integrations || [] : [];
    const kept = state.messages[scope].filter(
      (message) =>
        !fixtures.has(message.author) &&
        !(
          message.author === 'me' &&
          !message.edited &&
          integrations.some(
            (h) => h.channel === channel && message.text === h.name + ' · Yerel entegrasyon denemesi'
          )
        )
    );
    if (kept.length) state.messages[scope] = kept;
    else delete state.messages[scope];
  }
  state.conversations = state.conversations.filter((conversation) => {
    const members = conversation.people.filter((p) => !fixtures.has(p));
    if (members.length === conversation.people.length) return true;
    conversation.people = members;
    const scope = 'dm/' + conversation.id;
    const namedUserGroup = conversation.name && conversation.id !== 'group-studio';
    if (!members.length && !namedUserGroup && !state.messages[scope]?.length && !state.drafts[scope])
      return false;
    // Retain genuine writing with its draft and attachment keys, without a fictional recipient.
    if (!members.length) {
      conversation.archived = true;
      if (!conversation.name || (conversation.id === 'group-studio' && conversation.name === 'Akşam Ekibi'))
        conversation.name = 'Kaydedilen yerel sohbet';
    }
    return true;
  });
  for (const room of Object.values(state.serverInfo)) {
    for (const key of ['members', 'bans', 'applications'])
      if (room[key]) room[key] = room[key].filter((id) => !fixtures.has(id));
    for (const key of ['timeouts', 'assignments'])
      for (const id of fixtures) if (room[key]) delete room[key][id];
    if (room.audit) room.audit = room.audit.filter((entry) => !fixtures.has(entry.subject));
  }
  for (const person of Object.values(state.people)) names.delete(person.name);
  return names;
}

function editedRoom(room) {
  if (!room) return false;
  return Object.entries(room).some(([key, value]) => {
    if (key === 'channels') return false;
    if (value && typeof value === 'object') return Object.keys(value).length > 0;
    return Boolean(value);
  });
}

export function migrateLegacySocial(storage) {
  if (migrated.has(storage)) return;
  const read = (key, fallback) => JSON.parse(storage.getItem(prefix + key)) ?? fallback;
  const write = (key, value) => storage.setItem(prefix + key, JSON.stringify(value));
  const raw = storage.getItem(socialKey);
  const state = raw ? JSON.parse(raw) : emptySocialState();
  if (raw && state.version !== 1) {
    if (state.version !== 2) throw Error('Sosyal veri sürümü bu istemciyle uyumlu değil.');
    migrated.add(storage);
    return;
  }
  state.addressRequests ??= {};
  const oldNames = removeActors(state),
    saved = read('servers', []);
  const records = new Map(saved.map((server) => [server.id, server]));
  const spaces = saved.filter((server) => !spaceNames.has(server.id));
  for (const [id, originalName] of spaceNames) {
    const room = state.serverInfo[id],
      record = records.get(id);
    const used = (key) =>
      Boolean(state.messages['server/' + id + '/' + key]?.length || state.drafts['server/' + id + '/' + key]);
    const channels = (room?.channels || []).filter(
      (ch) =>
        used(ch.id) ||
        oldChannels.get(ch.id) !== ch.name ||
        Object.keys(ch).some((key) => !['id', 'type', 'name'].includes(key))
    );
    const renamed = record?.name && record.name !== originalName;
    if (!channels.length && !renamed && !record?.icon && !editedRoom(room)) {
      delete state.serverInfo[id];
      continue;
    }
    spaces.push({ ...record, id, name: renamed ? record.name : 'Kurtarılan yerel alan' });
    if (room && channels.length) {
      // Keep explicitly edited structure, settings and any parents referenced by a retained thread.
      const parents = new Set(channels.map((c) => c.parent).filter(Boolean));
      room.channels = room.channels.filter(
        (ch) =>
          channels.includes(ch) ||
          parents.has(ch.id) ||
          ch.id === room.welcome?.channel ||
          room.integrations?.some?.((hook) => hook.channel === ch.id)
      );
    }
  }
  const visible = new Set(spaces.map((server) => server.id));
  write('servers', spaces);
  write(
    'folders',
    read('folders', [])
      .map((folder) => ({ ...folder, members: folder.members.filter((id) => visible.has(id)) }))
      .filter((folder) => folder.members.length)
  );
  write(
    'guildUnread',
    Object.fromEntries(
      Object.entries(read('guildUnread', {})).filter(([id]) => visible.has(id) && !spaceNames.has(id))
    )
  );
  write(
    'inbox',
    read('inbox', []).filter((item) => !oldNames.has(item.personName))
  );
  state.version = 2;
  storage.setItem(socialKey, JSON.stringify(state));
  migrated.add(storage);
}
