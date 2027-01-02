self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data || {};
  var action = event.action || '';
  var kind = data.kind || 'auth';
  var targetUrl = data.openUrl || '/?launcher=1';

  // If user tapped an explicit action button inside an auth reactivation system popup
  if ((action === 'approve' || action === 'deny') && data.challengeId) {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
        if (clientList.length > 0) {
          var client = clientList[0];
          client.postMessage({
            type: 'HCE_VERIFY_NOTIFICATION_ACTION',
            challengeId: data.challengeId,
            action: action,
          });
          if (typeof client.focus === 'function') return client.focus();
          return undefined;
        }
        return self.clients.openWindow(targetUrl);
      })
    );
    return;
  }

  // Default tap: focus existing app window and route to the right section
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var c = clientList[i];
        if (c.url && typeof c.focus === 'function') {
          if (kind === 'message') {
            c.postMessage({ type: 'HCE_OPEN_MESSAGES', channelId: data.channelId || 'general' });
          } else if (kind === 'patient') {
            c.postMessage({ type: 'HCE_OPEN_HOME', patientId: data.patientId || '' });
          } else {
            c.postMessage({ type: 'HCE_OPEN_APPROVALS', challengeId: data.challengeId || '' });
          }
          return c.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});

self.addEventListener('periodicsync', function (event) {
  if (event.tag === 'hce-launcher-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
        clientList.forEach(function (client) {
          client.postMessage({ type: 'HCE_BACKGROUND_SYNC_TICK' });
        });
      })
    );
  }
});
