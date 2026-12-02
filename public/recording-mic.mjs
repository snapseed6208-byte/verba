export async function openMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    throw Error('此浏览器无法录音，请用支持麦克风的浏览器打开。');
  }
  return navigator.mediaDevices.getUserMedia({audio:true});
}

export function releaseMicrophone(stream) {
  stream?.getTracks().forEach(track=>track.stop());
}
