window.OneSignalDeferred = window.OneSignalDeferred || []
window.OneSignalDeferred.push(async function (OneSignal) {
  await OneSignal.init({
    appId: '1e904663-2270-486d-9970-81c4ae75fe91',
    allowLocalhostAsSecureOrigin: true,
  })
})
