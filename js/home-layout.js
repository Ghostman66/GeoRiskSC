// Ajustar la portada completa al área visible, también al cambiar el zoom.
(() => {
  const gate=document.getElementById('georiskGate');
  const stage=gate?.querySelector('.gr-home-stage');
  if(!stage)return;
  function fitHome(){
    const width=gate.clientWidth,height=gate.clientHeight;
    if(!width||!height)return;
    const canvasWidth=Math.max(1100,width),canvasHeight=Math.max(650,height);
    const scale=Math.min(width/canvasWidth,height/canvasHeight);
    stage.style.width=canvasWidth+'px';stage.style.height=canvasHeight+'px';
    stage.style.left=(width-canvasWidth*scale)/2+'px';
    stage.style.top=(height-canvasHeight*scale)/2+'px';
    stage.style.transform='scale('+scale+')';
  }
  fitHome();
  window.addEventListener('resize',fitHome);
  if(window.ResizeObserver)new ResizeObserver(fitHome).observe(gate);
})();
