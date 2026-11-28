const dot = document.getElementById('dot');
const svc = document.getElementById('svc');

chrome.runtime.sendMessage({ type: 'helper', path: '/ping', method: 'GET', timeout: 4000 }, (res) => {
  if (res && res.data && res.data.ok) {
    dot.className = 'dot ok';
    svc.textContent = '本地合成服务运行中 · ffmpeg 就绪';
  } else {
    dot.className = 'dot bad';
    svc.textContent = '本地合成服务未启动';
    svc.title = (res && res.error) || '双击 bili-helper\\start-hidden.vbs 可启动';
  }
});

document.getElementById('open').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'openFolder', path: '' }, () => window.close());
});
