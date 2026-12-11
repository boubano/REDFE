// Zone de signature manuscrite (doigt ou stylet). Encre noire sur fond blanc, quel que soit le thème.
export function pad(canvas) {
  const W = 600, H = 170;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
  let down = false, length = 0, last = null;
  const pos = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
  canvas.onpointerdown = e => { down = true; canvas.setPointerCapture(e.pointerId); last = pos(e); ctx.beginPath(); ctx.moveTo(...last); };
  canvas.onpointermove = e => {
    if (!down) return;
    const p = pos(e); length += Math.hypot(p[0] - last[0], p[1] - last[1]); last = p;
    ctx.lineTo(...p); ctx.stroke();
  };
  canvas.onpointerup = canvas.onpointercancel = () => { down = false; };
  return {
    clear() { ctx.clearRect(0, 0, W, H); length = 0; },
    // Une signature doit avoir un tracé minimal ; un simple point est refusé.
    isSigned: () => length > 60,
    toDataURL() {
      const out = document.createElement('canvas'); out.width = W; out.height = H;
      const o = out.getContext('2d'); o.fillStyle = '#fff'; o.fillRect(0, 0, W, H); o.drawImage(canvas, 0, 0);
      return out.toDataURL('image/png');
    },
  };
}
