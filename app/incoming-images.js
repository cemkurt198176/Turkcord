const imageExtension = /\.(?:png|apng|jpe?g|jfif|gif|webp|avif|bmp|tiff?|svgz?|ico|heic|heif|jxl)$/i;
export const isImageAttachment = (attachment) =>
  Boolean(
    attachment && (/^image\//i.test(attachment.type || '') || imageExtension.test(attachment.name || ''))
  );

export function imagePolicy(scope, message, relationship, preferences) {
  if (message?.author === 'me' || !isImageAttachment(message?.attachment)) return 'show';
  const key = scope.startsWith('server/')
    ? 'sensitiveChannel'
    : relationship === 'friend'
      ? 'sensitiveFriend'
      : 'sensitiveOther';
  const choice = preferences[key];
  if (choice === 'Engelle') return 'block';
  if (choice === 'Göster') return 'show';
  return 'conceal';
}

export function imageRevealKey(scope, message) {
  const a = message.attachment;
  return JSON.stringify([scope, message.id, message.author, a.key, a.digest || '']);
}
