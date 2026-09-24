let count = 0;
document.getElementById('count').onclick = () => { document.getElementById('counter').textContent = String(++count); };
document.getElementById('scroll-space').style.height = '900px';
const canvas = document.getElementById('source');
const context = canvas.getContext('2d');
let frame = 0;
function draw() {
  context.fillStyle = '#153344'; context.fillRect(0, 0, 640, 360);
  context.fillStyle = '#7bdcc9'; context.font = 'bold 32px sans-serif'; context.fillText('Share My Window', 35, 85);
  context.fillStyle = '#eef4ff'; context.font = '20px sans-serif'; context.fillText('ISOLATED WEBRTC TEST', 35, 125);
  context.fillText(`Frame ${++frame}`, 35, 175);
  context.fillStyle = '#7bdcc9'; context.fillRect(35 + frame % 500, 245, 50, 50);
}
draw(); setInterval(draw, 100);
