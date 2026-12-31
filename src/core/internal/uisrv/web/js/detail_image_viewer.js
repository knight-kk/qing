// ==================== 响应体「图片」查看器 ====================
// 图片查看器交互设计要点：
// · 字节来源：完整 respBodyBase64 → /api/flow/{id}/body/decoded（落盘 + 按 Content-Encoding 解码）→ 说明态
// · 一律 blob URL + img.decode：data URL 会多一份 base64 常驻，且解码失败拿不到原因
// · 9 个按钮：缩小 / 放大 / 原始大小 / 适应窗口 / 左旋 / 右旋 / 显示边界 / 重置 / 另存为
// · 「显示边界」在图片外沿绘制 1px 边框，不影响 1:1 原始像素尺寸
const IMG_KIND = { jpeg:'JPG', jpg:'JPG', png:'PNG', gif:'GIF', webp:'WebP', bmp:'BMP',
                   svg:'SVG', 'svg+xml':'SVG', ico:'ICO', avif:'AVIF', tiff:'TIFF', heic:'HEIC' };
const IMG_EXT  = { jpeg:'jpg', jpg:'jpg', png:'png', gif:'gif', webp:'webp', bmp:'bmp',
                   svg:'svg', 'svg+xml':'svg', ico:'ico', avif:'avif', tiff:'tiff' };
const IMG_FULL_AUTO_MAX = 16 * 1024 * 1024;   // ≤16MB 自动拉完整图；更大的点一下再拉
const IMG_CACHE_MAX = 3;                       // 完整图缓存最近 3 张
function respImageSub(f){
  const ct = String(f.respContentType || headerVal(f.respHeaders, 'content-type') || '');
  return (ct.split('/')[1] || '').split(';')[0].trim().toLowerCase();
}
function imageKindLabel(f){
  const sub = respImageSub(f);
  if(IMG_KIND[sub]) return IMG_KIND[sub];
  const m = /\.([a-z0-9]+)(?:$|[?#])/i.exec(f.path || f.url || '');
  if(m && IMG_KIND[m[1].toLowerCase()]) return IMG_KIND[m[1].toLowerCase()];
  return sub ? sub.toUpperCase() : 'IMG';
}
function respImageMime(f){
  const ct = String(f.respContentType || headerVal(f.respHeaders, 'content-type') || '').split(';')[0].trim();
  return /^image\//i.test(ct) ? ct : 'image/png';
}

// ---------- 完整图缓存（最近 3 张；淘汰时释放 blob URL，避免内存泄漏） ----------
const _imgCache = new Map();   // id → { blob, url, mime, size }
function imgCacheGet(id){
  const e = _imgCache.get(id);
  if(e){ _imgCache.delete(id); _imgCache.set(id, e); }   // LRU：命中即提到队尾
  return e || null;
}
function imgCachePut(id, ent){
  const old = _imgCache.get(id);
  if(old){ try{ URL.revokeObjectURL(old.url); }catch(_){} _imgCache.delete(id); }
  _imgCache.set(id, ent);
  while(_imgCache.size > IMG_CACHE_MAX){
    const k = _imgCache.keys().next().value;
    const v = _imgCache.get(k);
    try{ URL.revokeObjectURL(v.url); }catch(_){}
    _imgCache.delete(k);
  }
}

// 内存里的 base64 是否完整：被 512KB 上限或「记录正文体积上限」裁过就不能拿来预览
function imgBase64Usable(f){
  if(!f || (!(f._respBytes instanceof Uint8Array) && !f.respBodyBase64)) return false;
  if(f.respTruncated) return false;
  const total = Number(f.respBodySize || f.respSize || 0);
  const kept  = Number(f.respBodyKept || 0);
  return !(kept > 0 && total > kept);
}
// 「一个字节都没有」时给可执行的原因（对齐 bodyCompletenessInfo 的分档）
function imgNoBytesReason(f){
  if(!f) return QI18N.t('di.no_img_bytes');
  if(f.statusCode === 304) return QI18N.t('di.status_304_cached');
  const omit = String(f.respBodyOmitted || '');
  if(omit === 'binary_type') return QI18N.t('di.omit_bin_type');
  if(omit === 'too_large')   return QI18N.t('di.omit_too_large');
  if(omit === 'spool_evicted') return QI18N.t('di.omit_evicted');
  if(omit === 'spool_failed')  return QI18N.t('di.omit_spool_fail');
  if(f.respTruncated) return QI18N.t('di.img_trunc_no_file');
  if(Number(f.respBodySize || 0) === 0) return QI18N.t('di.no_resp_body');
  return QI18N.t('di.no_img_bytes');
}

// ---------- 取字节 ----------
// 优先级：完整 base64 → 落盘文件的「解码后正文」端点（内核解 br/gzip）
async function imgBytes(f){
  if(imgBase64Usable(f)) return { bytes: (f._respBytes instanceof Uint8Array) ? f._respBytes : bytesFromBase64(f.respBodyBase64), mime: respImageMime(f) };
  if(!f.respBodyFile && !isRespBodyLite(f)){
    const e = new Error(imgNoBytesReason(f));
    e.kind = 'nobytes';
    throw e;
  }
  const r = await coreFetch(flowApiBase(f.id, flowSource(f)) + '/body/decoded');
  if(!r.ok){
    const d = await r.json().catch(() => ({}));
    const e = new Error((d && d.error) || ('HTTP ' + r.status));
    e.kind = 'bytes';
    throw e;
  }
  const buf = new Uint8Array(await r.arrayBuffer());
  const mime = String(r.headers.get('Content-Type') || respImageMime(f)).split(';')[0].trim();
  return { bytes: buf, mime: mime };
}
// 取（并缓存）完整图；查看、复制、另存为共用同一份，避免重复读盘
async function imgEnsure(f){
  const key = flowRefKey(f.id, flowSource(f));
  const hit = imgCacheGet(key);
  if(hit) return hit;
  const got = await imgBytes(f);
  const blob = new Blob([got.bytes], { type: got.mime || 'image/png' });
  const ent = { blob: blob, url: URL.createObjectURL(blob), mime: got.mime, size: got.bytes.length };
  imgCachePut(key, ent);
  return ent;
}

// ---------- 复制图片（写系统剪贴板） ----------
// 目标：复制出来是**真正的图片**（可直接粘到桌面/微信/Word），不是 base64 文本。
// 首选交内核写 Win32 剪贴板（CF_DIB + CF_HDROP）：WebView2 自己写只注册 PNG 自有格式，资源管理器读不到。
// 关键纪律：**先解码校验再转 PNG** —— 把坏字节直接塞给剪贴板就是那条
// 『Failed to read or decode ClipboardItemData for type image/png』。
function imgIsPng(b){
  return !!b && b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}
// 字节 → 应用的旋转角度的 PNG（同时也是一次解码校验）
async function imgToPngBlob(bytes, mime, deg){
  const d = ((Number(deg) || 0) % 360 + 360) % 360;
  if(d === 0 && imgIsPng(bytes) && imgState.natW > 0) return new Blob([bytes], { type: 'image/png' });   // 不重编码、不碰 canvas 尺寸上限
  const blob = new Blob([bytes], { type: mime || 'image/png' });
  let bmp;
  try{ bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch(e){ bmp = await createImageBitmap(blob); }
  const swap = d === 90 || d === 270;
  const w = swap ? bmp.height : bmp.width;
  const h = swap ? bmp.width : bmp.height;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.translate(w / 2, h / 2);
  ctx.rotate(d * Math.PI / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  if(bmp.close) try{ bmp.close(); }catch(_){}
  return await new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error(QI18N.t('di.png_convert_fail'))), 'image/png'));
}
async function copyImageBlob(bytes, mime, deg){
  if(!bytes || !bytes.length) throw new Error(QI18N.t('dp.no_img_bytes'));
  let pngBlob;
  try{ pngBlob = await imgToPngBlob(bytes, mime, deg); }
  catch(e){ const err = new Error(QI18N.t('di.decode_fail')); err.kind = 'decode'; throw err; }
  // 首选：交内核用 Win32 写剪贴板（CF_DIB + CF_HDROP）—— 桌面/资源管理器/微信都认。
  try{
    const buf = await pngBlob.arrayBuffer();
    const r = await coreFetch(CORE + '/api/clipboard/image', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ pngBase64: bytesToBase64(new Uint8Array(buf)) })
    });
    const d = await r.json().catch(()=>({}));
    if(r.ok && d && d.ok) return;
    throw new Error((d && d.error) || ('HTTP ' + r.status));
  }catch(err){
    // 兜底：内核不可用（纯前端预览）时退回浏览器 Clipboard API（资源管理器可能仍粘不出文件）
    if(navigator.clipboard && typeof ClipboardItem !== 'undefined'){
      try{
        await navigator.clipboard.write([ new ClipboardItem({ 'image/png': pngBlob }) ]);
        return;
      }catch(e2){
        const er = new Error(QI18N.t('di.clip_fail')); er.kind = 'clipboard'; throw er;
      }
    }
    const er = new Error(QI18N.t('di.clip_fail')); er.kind = 'clipboard'; throw er;
  }
}
function imgErrText(e, f){
  if(e && e.kind === 'decode')    return QI18N.t('di.decode_fail');
  if(e && e.kind === 'clipboard') return QI18N.t('di.clip_fail');
  if(e && e.kind === 'bytes')     return String(e.message || QI18N.t('di.read_img_fail'));
  if(f && !imgBase64Usable(f) && !f.respBodyFile) return imgNoBytesReason(f);
  return String((e && e.message) || e || QI18N.t('fa.unknown_error'));
}
async function copyRespImage(f){
  try{
    const ent = await imgEnsure(f);
    const bytes = new Uint8Array(await ent.blob.arrayBuffer());
    await copyImageBlob(bytes, ent.mime, imgState.deg);
    toast(QI18N.t('di.copied_img'));
  }catch(e){
    // 只有「字节确实存在」时才给「另存为」出口，避免给一个点了也失败的按钮
    const canSave = !!(f && (imgBase64Usable(f) || f.respBodyFile));
    const msg = QI18N.t('di.copy_img_fail', { msg: imgErrText(e, f) });
    if(canSave) toast(msg, { act: { label: QI18N.t('dp.save_as_btn'), onClick: function(){ imgSave(f); } } });
    else toast(msg);
  }
}
// 复制 multipart 里的图片字段（部件自带原始字节与 contentType）
async function copyMultipartImage(part){
  try{
    await copyImageBlob(part && part.bytes, (part && part.contentType) || 'image/png', 0);
    toast(QI18N.t('di.copied_img'));
  }catch(e){
    toast(QI18N.t('di.copy_img_fail', { msg: imgErrText(e, null) }));
  }
}
function imgExtSniff(b){
  if(!b || b.length < 4) return '';
  if(b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if(b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if(b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if(b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  if(b.length > 12 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return '';
}
// 另存为：永远保存**解码后的原始字节**（保真，不应用缩放/旋转）
async function imgSave(f){
  try{
    const ent = await imgEnsure(f);
    const bytes = new Uint8Array(await ent.blob.arrayBuffer());
    const ext = imgExtSniff(bytes) || IMG_EXT[respImageSub(f)] || 'png';
    await qingDownload('qing-image.' + ext, new Blob([bytes], { type: ent.mime || 'application/octet-stream' }));
  }catch(e){
    toast(QI18N.t('di.save_img_fail', { msg: imgErrText(e, f) }));
  }
}

// ---------- 查看器：工具条 + 状态机 ----------
// 9 个按钮（id 与 tooltip 一一对应，断言 assert_respimage 会逐字核对）
function getImgActsHtml(){
  const _imgFmtTip = (s) => (window.QPLAT && QPLAT.formatShortcutText ? QPLAT.formatShortcutText(s) : s);
  return `
          <button class="tb" data-imgact="in"     data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_zoom_out') + ' (Alt+-)'))}">${qSvg('ic_action_zoom_out')}</button>
          <button class="tb" data-imgact="out"    data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_zoom_in') + ' (Alt++)'))}">${qSvg('ic_action_zoom_in')}</button>
          <button class="tb" data-imgact="actual" data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_actual_tip') + ' 1:1 (Alt+1)'))}"><span class="img-1to1">1:1</span></button>
          <button class="tb" data-imgact="fit"    data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_fit_tip') + ' (Alt+0)'))}">${qSvg('ic_action_expand')}</button>
          <button class="tb" data-imgact="rotl"   data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_rot_l') + ' (Alt+Shift+R)'))}">${qSvg('ic_action_rotate', 'qi u-flip-x')}</button>
          <button class="tb" data-imgact="rotr"   data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_rot_r') + ' (Alt+R)'))}">${qSvg('ic_action_rotate')}</button>
          <button class="tb" data-imgact="bound"  data-tip="${esc(_imgFmtTip(QI18N.t('dp.img_bound_tip') + ' (Alt+B)'))}">${qSvg('ui_bound')}</button>
          <button class="tb" data-imgact="reset"  data-tip="${esc(QI18N.t('dp.img_reset_tip'))}">${qSvg('ic_action_zoom_reset')}</button>
          <button class="tb" data-imgact="save"   data-tip="${esc(QI18N.t('dp.save_as_btn'))}">${qSvg('ic_action_download')}</button>`;
}
Object.defineProperty(window, 'IMG_ACTS_HTML', { get: getImgActsHtml, configurable: true });
function renderImageView(f){
  const kind = imageKindLabel(f);
  const size = fmtSize(f.respBodySize || f.respSize || 0);
  return `
    <div class="img-view" data-img-ext="${esc(IMG_EXT[respImageSub(f)] || 'png')}">
      <div class="img-bar">
        <span class="img-info"><b class="img-kind">${esc(kind)}</b><span class="img-sep">|</span><span class="img-dim">…</span><span class="img-sep">|</span><span class="img-size">${esc(size)}</span></span>
        <span class="img-mode"></span>
      </div>
      <div class="img-stage"><div class="img-loading" aria-busy="true">${esc(QI18N.t('di.loading_img'))}</div></div>
    </div>`;
}

// 每次渲染图片视图都归位；gz 标记「当前字节来自解压端点」（复制时不要再叠加旋转以外的处理）
const imgState = { mode:'fit', zoom:1, deg:0, dx:0, dy:0, border:false, natW:0, natH:0, stageW:0, stageH:0, bytes:0, mime:'' };
let _imgDragMove = null, _imgDragUp = null, _imgHotkeysBound = false, _imgSeq = 0, _imgRO = null;
function resetImgState(){
  imgState.mode = 'fit'; imgState.zoom = 1; imgState.deg = 0;
  imgState.dx = 0; imgState.dy = 0; imgState.border = false;
  imgState.natW = 0; imgState.natH = 0; imgState.stageW = 0; imgState.stageH = 0;
  imgState.bytes = 0; imgState.mime = '';
}
function imgEl(){ return document.querySelector('#respBody .img-el'); }
function imgStageEl(){ return document.querySelector('#respBody .img-stage'); }
function imgRotated(){ return ((imgState.deg % 180) + 180) % 180 === 90; }
// 适应窗口：contain 且**不放大**（小图保持 1:1，不被拉糊）；旋转 90° 时按交换后的宽高算
function imgFitZoom(){
  const w0 = imgState.natW, h0 = imgState.natH;
  const sw = imgState.stageW, sh = imgState.stageH;
  if(!w0 || !h0 || !sw || !sh) return 1;
  const rot = imgRotated();
  const w = rot ? h0 : w0, h = rot ? w0 : h0;
  return Math.max(0.05, Math.min(1, sw / w, sh / h));
}
// 小图不允许拖出画布：按缩放后的可视尺寸钳制平移量
function imgClamp(){
  if(!imgState.natW || !imgState.natH || !imgState.stageW || !imgState.stageH){ imgState.dx = 0; imgState.dy = 0; return; }
  const rot = imgRotated();
  const bw = (rot ? imgState.natH : imgState.natW) * imgState.zoom;
  const bh = (rot ? imgState.natW : imgState.natH) * imgState.zoom;
  const mx = Math.max(0, (bw - imgState.stageW) / 2);
  const my = Math.max(0, (bh - imgState.stageH) / 2);
  imgState.dx = Math.max(-mx, Math.min(mx, imgState.dx));
  imgState.dy = Math.max(-my, Math.min(my, imgState.dy));
}
function imgModeText(){
  const z = Math.round(imgState.zoom * 100);
  // 放得下时「适应窗口」就是 100%，直接写 100%；缩过才标「适应」
  if(imgState.mode === 'fit' && imgState.zoom < 0.999) return QI18N.t('dp.img_fit') + ' · ' + z + '%';
  return z + '%';
}
function imgApply(){
  const el = imgEl();
  if(!el) return;
  el.style.transform = `translate(${imgState.dx}px, ${imgState.dy}px) rotate(${imgState.deg}deg) scale(${imgState.zoom})`;
  el.classList.toggle('bordered', !!imgState.border);
  const mode = document.querySelector('#respBody .img-mode');
  if(mode) mode.textContent = imgModeText();
  const bb = document.querySelector('#respImgActs [data-imgact="bound"]');
  if(bb) bb.classList.toggle('on', !!imgState.border);
}
function imgSetMode(m){
  imgState.mode = m;
  if(m === 'fit'){ imgState.zoom = imgFitZoom(); imgState.dx = 0; imgState.dy = 0; }
  else if(m === 'actual'){ imgState.zoom = 1; imgState.dx = 0; imgState.dy = 0; }
  imgClamp(); imgApply();
}
// 指针锚点缩放：t' = t + (1-k)·(P - C - t)（与旋转角无关，推导见 PLAN §8）
function imgZoomBy(k, anchor){
  const stage = imgStageEl();
  if(!stage || !imgState.natW) return;
  const rect = stage.getBoundingClientRect();
  const C = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const P = anchor || C;
  const z2 = Math.min(16, Math.max(0.05, imgState.zoom * k));
  const real = z2 / imgState.zoom;
  if(!isFinite(real) || real === 1) return;
  imgState.dx += (1 - real) * (P.x - C.x - imgState.dx);
  imgState.dy += (1 - real) * (P.y - C.y - imgState.dy);
  imgState.zoom = z2;
  imgState.mode = 'custom';
  imgClamp(); imgApply();
}
function imgRotate(d){
  imgState.deg = (imgState.deg + d + 360) % 360;
  if(imgState.mode === 'fit'){ imgState.zoom = imgFitZoom(); imgState.dx = 0; imgState.dy = 0; }
  imgClamp(); imgApply();
}
function imgFail(stage, f, err){
  if(!stage) return;
  const kind = (err && err.kind) || '';
  const noBytes = kind === 'nobytes';
  const readFail = kind === 'bytes';
  const title = noBytes ? QI18N.t('di.no_img_title') : (readFail ? QI18N.t('di.read_img_fail') : QI18N.t('di.decode_img_title'));
  let detail;
  if(noBytes)       detail = String((err && err.message) || imgNoBytesReason(f));
  else if(readFail) detail = String((err && err.message) || QI18N.t('di.read_img_fail'));
  else              detail = String((err && err.message) || QI18N.t('di.bytes_decode_fail'));
  stage.innerHTML = '<div class="img-msg">'
    + '<div class="img-msg-t">' + title + '</div>'
    + '<div class="img-msg-d">' + esc(detail) + '</div>'
    + '<div class="img-msg-acts">'
    + (f && f.respBodyFile ? '<button class="btn" type="button" data-imgfail="load">' + esc(QI18N.t('di.retry_load')) + '</button>' : '')
    + '<button class="btn" type="button" data-imgfail="hex">' + esc(QI18N.t('di.view_hex')) + '</button>'
    + '</div></div>';
}
function imgBindFailActions(f, box, seq){
  const stage = box.querySelector('.img-stage');
  if(!stage) return;
  stage.querySelectorAll('[data-imgfail]').forEach(function(b){
    b.onclick = function(){
      if(b.dataset.imgfail === 'hex'){
        if(window._QDetail && typeof window._QDetail.setTempViewOnce === 'function') window._QDetail.setTempViewOnce('resp', 'body', f, 'hex');
        else state.respView = 'hex';
        if(state._detailCache) renderDetailBody(state._detailCache);
        return;
      }
      imgStartLoad(f, box, seq);
    };
  });
}
async function imgStartLoad(f, box, seq){
  const stage = box.querySelector('.img-stage');
  if(!stage) return;
  stage.innerHTML = '<div class="img-loading" aria-busy="true">' + esc(QI18N.t('di.loading_img')) + '</div>';
  try{
    const ent = await imgEnsure(f);
    if(seq !== _imgSeq) return;
    const img = new Image();
    img.className = 'img-el'; img.tabIndex = 0;
    img.alt = QI18N.t('di.resp_img_alt');
    img.decoding = 'async';
    img.style.visibility = 'hidden';   // 套好 fit 再显示，避免闪一下原尺寸
    img.src = ent.url;
    try{ await img.decode(); }catch(e){ const er = new Error(QI18N.t('di.bytes_decode_fail')); er.kind = 'decode'; throw er; }
    if(seq !== _imgSeq) return;
    stage.innerHTML = '';
    stage.appendChild(img);
    imgState.natW = img.naturalWidth || 0;
    imgState.natH = img.naturalHeight || 0;
    imgState.bytes = ent.size;
    imgState.mime = ent.mime;
    const rect = stage.getBoundingClientRect();
    imgState.stageW = rect.width;
    imgState.stageH = rect.height;
    const dim = box.querySelector('.img-dim');
    if(dim) dim.textContent = imgState.natW ? (imgState.natW + ' x ' + imgState.natH) : '—';
    const sz = box.querySelector('.img-size');
    if(sz){
      const tx = Number(f.respBodySize || f.respSize || 0);
      sz.textContent = fmtSize(ent.size) + (tx && tx !== ent.size ? QI18N.t('di.transfer_size', { size: fmtSize(tx) }) : '');
    }
    imgSetMode('fit');
    img.style.visibility = '';
    imgBindGestures(stage, img);
  }catch(err){
    if(seq !== _imgSeq) return;
    imgFail(stage, f, err);
    imgBindFailActions(f, box, seq);
  }
}
function imgBindGestures(stage, el){
  stage.onwheel = function(e){
    if(!imgState.natW) return;
    e.preventDefault();
    imgZoomBy(e.deltaY < 0 ? 1.1 : 1/1.1, { x: e.clientX, y: e.clientY });
  };
  stage.ondblclick = function(){
    if(!imgState.natW) return;
    imgSetMode(imgState.mode === 'fit' ? 'actual' : 'fit');
  };
  // 拖拽平移：move/up 挂 document（移出画布也能继续拖），每次重渲染先解绑上一次
  if(_imgDragMove) document.removeEventListener('mousemove', _imgDragMove);
  if(_imgDragUp)   document.removeEventListener('mouseup', _imgDragUp);
  let drag = null;
  _imgDragMove = function(e){
    if(!drag) return;
    imgState.dx = drag.dx + (e.clientX - drag.x);
    imgState.dy = drag.dy + (e.clientY - drag.y);
    imgClamp(); imgApply();
  };
  _imgDragUp = function(){ if(drag){ drag = null; stage.classList.remove('dragging'); } };
  stage.onmousedown = function(e){
    if(e.button !== 0) return;
    const rect = stage.getBoundingClientRect();
    imgState.stageW = rect.width; imgState.stageH = rect.height;
    drag = { x: e.clientX, y: e.clientY, dx: imgState.dx, dy: imgState.dy };
    stage.classList.add('dragging');
    e.preventDefault();
  };
  document.addEventListener('mousemove', _imgDragMove);
  document.addEventListener('mouseup', _imgDragUp);
}
function imgBindActs(f, box){
  document.querySelectorAll('#respImgActs [data-imgact]').forEach(function(b){
    b.onclick = function(){
      const a = b.dataset.imgact;
      if(a === 'in')          imgZoomBy(1/1.25, null);
      else if(a === 'out')    imgZoomBy(1.25, null);
      else if(a === 'actual') imgSetMode('actual');
      else if(a === 'fit')    imgSetMode('fit');
      else if(a === 'rotl')   imgRotate(-90);
      else if(a === 'rotr')   imgRotate(90);
      else if(a === 'bound'){ imgState.border = !imgState.border; imgApply(); }
      else if(a === 'reset'){ imgState.deg = 0; imgSetMode('fit'); }
      else if(a === 'save')   imgSave(f);
    };
  });
}

function bindImageView(){
  const box = document.querySelector('#respBody .img-view');
  if(!box) return;
  const stage = box.querySelector('.img-stage');
  if(!stage) return;
  const f = state._detailCache;
  if(!f) return;

  resetImgState();
  const seq = ++_imgSeq;
  imgBindActs(f, box);

  // 面板尺寸变化（拖分栏 / 切布局）时重算适应窗口
  if(typeof ResizeObserver !== 'undefined'){
    if(_imgRO){ try{ _imgRO.disconnect(); }catch(_){} }
    _imgRO = new ResizeObserver(function(){
      const rect = stage.getBoundingClientRect();
      imgState.stageW = rect.width; imgState.stageH = rect.height;
      if(imgState.mode === 'fit' && imgState.natW){
        imgState.zoom = imgFitZoom(); imgState.dx = 0; imgState.dy = 0;
      }
      imgClamp(); imgApply();
    });
    try{ _imgRO.observe(stage); }catch(_){}
  }

  // 大图（>16MB）不自动拉：点一下再读，避免打开会话就卡
  const needFull = !imgBase64Usable(f);
  const sizeHint = Math.max(Number(f.respBodySize || 0), Number(f.respBodyFileSize || 0));
  if(needFull && f.respBodyFile && sizeHint > IMG_FULL_AUTO_MAX){
    stage.innerHTML = '<div class="img-msg">'
      + '<div class="img-msg-t">' + esc(QI18N.t('di.large_img_title', { size: fmtSize(sizeHint) })) + '</div>'
      + '<div class="img-msg-d">' + esc(QI18N.t('di.large_img_desc')) + '</div>'
      + '<div class="img-msg-acts"><button class="btn" type="button" data-imgfail="load">' + esc(QI18N.t('di.load_full_img')) + '</button>'
      + '<button class="btn" type="button" data-imgfail="hex">' + esc(QI18N.t('di.view_hex')) + '</button></div></div>';
    imgBindFailActions(f, box, seq);
    return;
  }
  imgStartLoad(f, box, seq);

  // Alt 快捷键（只在图片视图存在时生效，避免和全局快捷键打架）
  if(!_imgHotkeysBound){
    _imgHotkeysBound = true;
    document.addEventListener('keydown', function(e){
      if(!e.altKey) return;
      const v = document.querySelector('#respBody .img-view');
      if(!v) return;
      const k = window.QPLAT ? QPLAT.eventKey(e) : String(e.key || '').toLowerCase();
      let act = null;
      if(k === '+' || k === '=' || e.code === 'Equal') act = 'out';
      else if(k === '-' || k === '_' || e.code === 'Minus') act = 'in';
      else if(k === '1') act = 'actual';
      else if(k === '0') act = 'fit';
      else if(k === 'b') act = 'bound';
      else if(k === 'r') act = e.shiftKey ? 'rotl' : 'rotr';
      if(!act) return;
      e.preventDefault();
      const btn = v.querySelector('[data-imgact="' + act + '"]');
      if(btn) btn.click();
    });
  }
}
// ==================== 请求体「图片」查看器 ====================
// 与响应侧同一套 9 个按钮；差异只在字节来源（reqBodyBytes / body/decoded?side=req）
// 与 DOM 根（#reqBody / #reqImgActs）。
const reqImgState = { mode:'fit', zoom:1, deg:0, dx:0, dy:0, border:false, natW:0, natH:0, stageW:0, stageH:0, bytes:0, mime:'' };
let _reqImgRO = null, _reqImgSeq = 0, _reqImgDragMove = null, _reqImgDragUp = null;
const _reqImgCache = new Map();
function reqImgCacheGet(id){
  const e = _reqImgCache.get(id);
  if(e){ _reqImgCache.delete(id); _reqImgCache.set(id, e); }
  return e || null;
}
function reqImgCachePut(id, ent){
  const old = _reqImgCache.get(id);
  if(old){ try{ URL.revokeObjectURL(old.url); }catch(_){} _reqImgCache.delete(id); }
  _reqImgCache.set(id, ent);
  while(_reqImgCache.size > IMG_CACHE_MAX){
    const k = _reqImgCache.keys().next().value;
    const v = _reqImgCache.get(k);
    try{ URL.revokeObjectURL(v.url); }catch(_){}
    _reqImgCache.delete(k);
  }
}
function reqImageKindLabel(f){
  const sub = reqImageSub(f);
  if(IMG_KIND[sub]) return IMG_KIND[sub];
  const m = /\.([a-z0-9]+)(?:$|[?#])/i.exec(f.path || f.url || '');
  if(m && IMG_KIND[m[1].toLowerCase()]) return IMG_KIND[m[1].toLowerCase()];
  return sub ? sub.toUpperCase() : 'IMG';
}
function reqImageExt(f){ return IMG_EXT[reqImageSub(f)] || 'png'; }
function reqImgRoot(){ return document.querySelector('#reqBody .img-view'); }
function reqImgEl(){ return document.querySelector('#reqBody .img-el'); }
function reqImgStageEl(){ return document.querySelector('#reqBody .img-stage'); }
function reqImgRotated(){ return ((reqImgState.deg % 180) + 180) % 180 === 90; }
function reqImgFitZoom(){
  const w0 = reqImgState.natW, h0 = reqImgState.natH;
  const sw = reqImgState.stageW, sh = reqImgState.stageH;
  if(!w0 || !h0 || !sw || !sh) return 1;
  const rot = reqImgRotated();
  const w = rot ? h0 : w0, h = rot ? w0 : h0;
  return Math.max(0.05, Math.min(1, sw / w, sh / h));
}
function reqImgClamp(){
  if(!reqImgState.natW || !reqImgState.natH || !reqImgState.stageW || !reqImgState.stageH){ reqImgState.dx = 0; reqImgState.dy = 0; return; }
  const rot = reqImgRotated();
  const bw = (rot ? reqImgState.natH : reqImgState.natW) * reqImgState.zoom;
  const bh = (rot ? reqImgState.natW : reqImgState.natH) * reqImgState.zoom;
  const mx = Math.max(0, (bw - reqImgState.stageW) / 2);
  const my = Math.max(0, (bh - reqImgState.stageH) / 2);
  reqImgState.dx = Math.max(-mx, Math.min(mx, reqImgState.dx));
  reqImgState.dy = Math.max(-my, Math.min(my, reqImgState.dy));
}
function reqImgModeText(){
  const z = Math.round(reqImgState.zoom * 100);
  // 与响应侧同口径：放得下就是 100%，缩过才标「适应」
  if(reqImgState.mode === 'fit' && reqImgState.zoom < 0.999) return QI18N.t('dp.img_fit') + ' · ' + z + '%';
  return z + '%';
}
function reqImgApply(){
  const el = reqImgEl();
  if(!el) return;
  el.style.transform = `translate(${reqImgState.dx}px, ${reqImgState.dy}px) rotate(${reqImgState.deg}deg) scale(${reqImgState.zoom})`;
  el.classList.toggle('bordered', !!reqImgState.border);
  const mode = document.querySelector('#reqBody .img-mode');
  if(mode) mode.textContent = reqImgModeText();
  const bb = document.querySelector('#reqImgActs [data-imgact="bound"]');
  if(bb) bb.classList.toggle('on', !!reqImgState.border);
}
function reqImgSetMode(m){
  reqImgState.mode = m;
  if(m === 'fit'){ reqImgState.zoom = reqImgFitZoom(); reqImgState.dx = 0; reqImgState.dy = 0; }
  else if(m === 'actual'){ reqImgState.zoom = 1; reqImgState.dx = 0; reqImgState.dy = 0; }
  reqImgClamp(); reqImgApply();
}
function reqImgZoomBy(k, anchor){
  const stage = reqImgStageEl();
  if(!stage || !reqImgState.natW) return;
  const rect = stage.getBoundingClientRect();
  const C = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const P = anchor || C;
  const z2 = Math.min(16, Math.max(0.05, reqImgState.zoom * k));
  const real = z2 / reqImgState.zoom;
  if(!isFinite(real) || real === 1) return;
  reqImgState.dx += (1 - real) * (P.x - C.x - reqImgState.dx);
  reqImgState.dy += (1 - real) * (P.y - C.y - reqImgState.dy);
  reqImgState.zoom = z2;
  reqImgState.mode = 'custom';
  reqImgClamp(); reqImgApply();
}
function reqImgRotate(d){
  reqImgState.deg = (reqImgState.deg + d + 360) % 360;
  if(reqImgState.mode === 'fit'){ reqImgState.zoom = reqImgFitZoom(); reqImgState.dx = 0; reqImgState.dy = 0; }
  reqImgClamp(); reqImgApply();
}
async function reqImgBytes(f){
  // 去截断 / lite：请求体被剥离或内存副本不完整时直接走端点取全量字节
  if(f && (isReqBodyLite(f) || f.bodyLite || reqPartial(f))){
    const r = await coreFetch(flowApiBase(f.id, flowSource(f)) + '/body/decoded?side=req');
    if(!r.ok){
      const d = await r.json().catch(() => ({}));
      const e = new Error((d && d.error) || ('HTTP ' + r.status));
      e.kind = 'bytes';
      throw e;
    }
    const buf = new Uint8Array(await r.arrayBuffer());
    const mime = String(r.headers.get('Content-Type') || reqImageMime(f)).split(';')[0].trim();
    return { bytes: buf, mime, truncated: r.headers.get('X-Qing-Body-Truncated') === '1' };
  }
  const bytes = reqBodyBytes(f);
  if(!bytes || !bytes.length){
    const e = new Error(QI18N.t('di.no_req_img_bytes'));
    e.kind = 'nobytes';
    throw e;
  }
  return { bytes, mime: reqImageMime(f), truncated: !!f.reqTruncated };
}
async function reqImgEnsure(f){
  const key = 'req:' + flowRefKey(f.id, flowSource(f));
  const hit = reqImgCacheGet(key);
  if(hit) return hit;
  const got = await reqImgBytes(f);
  const blob = new Blob([got.bytes], { type: got.mime || 'image/png' });
  const ent = { blob, url: URL.createObjectURL(blob), mime: got.mime, size: got.bytes.length, truncated: !!got.truncated };
  reqImgCachePut(key, ent);
  return ent;
}
function reqImgFail(stage, f, err){
  if(!stage) return;
  const kind = (err && err.kind) || '';
  const noBytes = kind === 'nobytes';
  const readFail = kind === 'bytes';
  const title = noBytes ? QI18N.t('di.no_req_img_bytes') : (readFail ? QI18N.t('df.load_req_body_fail', { msg: '' }) : QI18N.t('di.decode_img_title'));
  const detail = noBytes
    ? QI18N.t('di.req_img_missing_desc')
    : String((err && err.message) || QI18N.t('di.bytes_decode_fail'));
  stage.innerHTML = '<div class="img-msg">'
    + '<div class="img-msg-t">' + title + '</div>'
    + '<div class="img-msg-d">' + esc(detail) + '</div>'
    + '<div class="img-msg-acts">'
    + '<button class="btn" type="button" data-reqimgfail="load">' + esc(QI18N.t('di.retry_load')) + '</button>'
    + '<button class="btn" type="button" data-reqimgfail="hex">' + esc(QI18N.t('di.view_hex')) + '</button>'
    + '</div></div>';
}
function reqImgBindFailActions(f, box, seq){
  const stage = box.querySelector('.img-stage');
  if(!stage) return;
  stage.querySelectorAll('[data-reqimgfail]').forEach(function(b){
    b.onclick = function(){
      if(b.dataset.reqimgfail === 'hex'){
        if(window._QDetail && typeof window._QDetail.setTempViewOnce === 'function') window._QDetail.setTempViewOnce('req', 'body', f, 'hex');
        else state.reqBodyView = 'hex';
        if(state._detailCache) renderDetailBody(state._detailCache);
        return;
      }
      reqImgStartLoad(f, box, seq);
    };
  });
}
async function reqImgStartLoad(f, box, seq){
  const stage = box.querySelector('.img-stage');
  if(!stage) return;
  stage.innerHTML = '<div class="img-loading" aria-busy="true">' + esc(QI18N.t('di.loading_img')) + '</div>';
  try{
    const ent = await reqImgEnsure(f);
    if(seq !== _reqImgSeq) return;
    const img = new Image();
    img.className = 'img-el'; img.tabIndex = 0;
    img.alt = QI18N.t('di.req_img_alt');
    img.decoding = 'async';
    img.src = ent.url;
    try{ await img.decode(); }catch(e){ const er = new Error(QI18N.t('di.bytes_decode_fail')); er.kind = 'decode'; throw er; }
    if(seq !== _reqImgSeq) return;
    stage.innerHTML = '';
    stage.appendChild(img);
    reqImgState.natW = img.naturalWidth || 0;
    reqImgState.natH = img.naturalHeight || 0;
    reqImgState.bytes = ent.size;
    reqImgState.mime = ent.mime;
    const rect = stage.getBoundingClientRect();
    reqImgState.stageW = rect.width;
    reqImgState.stageH = rect.height;
    const dim = box.querySelector('.img-dim');
    if(dim) dim.textContent = reqImgState.natW ? (reqImgState.natW + ' x ' + reqImgState.natH) : '—';
    const sz = box.querySelector('.img-size');
    if(sz){
      const tx = Number(f.reqBodySize || f.reqSize || 0);
      sz.textContent = fmtSize(ent.size) + (ent.truncated ? QI18N.t('di.truncated_tag') : '') + (tx && tx !== ent.size ? QI18N.t('di.transfer_size', { size: fmtSize(tx) }) : '');
    }
    reqImgSetMode('fit');
    reqImgBindGestures(stage, img);
  }catch(err){
    if(seq !== _reqImgSeq) return;
    reqImgFail(stage, f, err);
    reqImgBindFailActions(f, box, seq);
  }
}
function reqImgBindGestures(stage, el){
  stage.onwheel = function(e){
    if(!reqImgState.natW) return;
    e.preventDefault();
    reqImgZoomBy(e.deltaY < 0 ? 1.1 : 1/1.1, { x: e.clientX, y: e.clientY });
  };
  stage.ondblclick = function(){
    if(!reqImgState.natW) return;
    reqImgSetMode(reqImgState.mode === 'fit' ? 'actual' : 'fit');
  };
  if(_reqImgDragMove) document.removeEventListener('mousemove', _reqImgDragMove);
  if(_reqImgDragUp)   document.removeEventListener('mouseup', _reqImgDragUp);
  let drag = null;
  _reqImgDragMove = function(e){
    if(!drag) return;
    reqImgState.dx = drag.dx + (e.clientX - drag.x);
    reqImgState.dy = drag.dy + (e.clientY - drag.y);
    reqImgClamp(); reqImgApply();
  };
  _reqImgDragUp = function(){ if(drag){ drag = null; stage.classList.remove('dragging'); } };
  stage.onmousedown = function(e){
    if(e.button !== 0) return;
    const rect = stage.getBoundingClientRect();
    reqImgState.stageW = rect.width; reqImgState.stageH = rect.height;
    drag = { x: e.clientX, y: e.clientY, dx: reqImgState.dx, dy: reqImgState.dy };
    stage.classList.add('dragging');
    e.preventDefault();
  };
  document.addEventListener('mousemove', _reqImgDragMove);
  document.addEventListener('mouseup', _reqImgDragUp);
}
function reqImgBindActs(f, box){
  document.querySelectorAll('#reqImgActs [data-imgact]').forEach(function(b){
    b.onclick = function(){
      const a = b.dataset.imgact;
      if(a === 'in')          reqImgZoomBy(1/1.25, null);
      else if(a === 'out')    reqImgZoomBy(1.25, null);
      else if(a === 'actual') reqImgSetMode('actual');
      else if(a === 'fit')    reqImgSetMode('fit');
      else if(a === 'rotl')   reqImgRotate(-90);
      else if(a === 'rotr')   reqImgRotate(90);
      else if(a === 'bound'){ reqImgState.border = !reqImgState.border; reqImgApply(); }
      else if(a === 'reset'){ reqImgState.deg = 0; reqImgSetMode('fit'); }
      else if(a === 'save')   reqImgSave(f);
    };
  });
}
function bindReqImageView(){
  if(state.reqTab !== 'body') return;
  const box = reqImgRoot();
  if(!box) return;
  const f = state._detailCache;
  if(!f) return;
  if(currentReqViewKey(f) !== 'image') return;
  const stage = box.querySelector('.img-stage');
  if(!stage) return;
  reqImgState.mode = 'fit'; reqImgState.zoom = 1; reqImgState.deg = 0;
  reqImgState.dx = 0; reqImgState.dy = 0; reqImgState.border = false;
  reqImgState.natW = 0; reqImgState.natH = 0; reqImgState.stageW = 0; reqImgState.stageH = 0;
  const seq = ++_reqImgSeq;
  reqImgBindActs(f, box);
  if(typeof ResizeObserver !== 'undefined'){
    if(_reqImgRO){ try{ _reqImgRO.disconnect(); }catch(_){} }
    _reqImgRO = new ResizeObserver(function(){
      const rect = stage.getBoundingClientRect();
      reqImgState.stageW = rect.width; reqImgState.stageH = rect.height;
      if(reqImgState.mode === 'fit' && reqImgState.natW){
        reqImgState.zoom = reqImgFitZoom(); reqImgState.dx = 0; reqImgState.dy = 0;
      }
      reqImgClamp(); reqImgApply();
    });
    try{ _reqImgRO.observe(stage); }catch(_){}
  }
  reqImgStartLoad(f, box, seq);
}
async function copyReqImage(f){
  try{
    const ent = await reqImgEnsure(f);
    const bytes = new Uint8Array(await ent.blob.arrayBuffer());
    await copyImageBlob(bytes, ent.mime, reqImgState.deg);
    toast(QI18N.t('di.copied_img'));
  }catch(e){
    toast(QI18N.t('di.copy_img_fail', { msg: imgErrText(e, null) }));
  }
}
async function reqImgSave(f){
  try{
    const ent = await reqImgEnsure(f);
    const bytes = new Uint8Array(await ent.blob.arrayBuffer());
    const ext = imgExtSniff(bytes) || reqImageExt(f) || 'png';
    await qingDownload('qing-request-image.' + ext, new Blob([bytes], { type: ent.mime || 'application/octet-stream' }));
  }catch(e){
    toast(QI18N.t('di.save_img_fail', { msg: imgErrText(e, null) }));
  }
}
function renderReqImageView(f){
  const kind = reqImageKindLabel(f);
  const size = fmtSize(f.reqBodySize || f.reqSize || 0);
  return `
    <div class="img-view" data-img-ext="${esc(reqImageExt(f))}">
      <div class="img-bar">
        <span class="img-info"><b class="img-kind">${esc(kind)}</b><span class="img-sep">|</span><span class="img-dim">…</span><span class="img-sep">|</span><span class="img-size">${esc(size)}</span></span>
        <span class="img-mode"></span>
      </div>
      <div class="img-stage"><div class="img-loading" aria-busy="true">${esc(QI18N.t('di.loading_img'))}</div></div>
    </div>`;
}


function renderResponseBody(f){
  // 消息不在详情 JSON 里 —— 由 wsPanel 内部轮询 /api/flow/{id}/ws 增量拉取。
  if(state.respTab === 'sse') return renderSseTab(f);
  if(state.respTab === 'tcp') return renderTcpTab(f);
  if(state.respTab === 'ws') return renderWSPanel(f);
  if(state.respTab === 'headers'){
  return renderRespHdrBlock(f);   // ：响应头补齐与请求头同构的工具条
  }
  if(state.respTab === 'trailers'){
    return renderTrailerTab(f.respTrailers, QI18N.t('di.no_resp_trailers'));
  }
  if(state.respTab === 'raw'){
    if(currentRespViewKey(f) === 'hex')
      return `<div class="det-scroll${isSideWrapped('resp')?' wrap':''}"><div class="hex-view-inner">${renderHexView(respRawBytesDecoded(f))}</div></div>`;
    if(autoRespBodyReadable(f) && respPartial(f) && !f._largeRawLoaded && !f._largeLoading && !f._rawPartialTried && !respBodyOver(f, LARGE_RAW_MAX)){ f._rawPartialTried = true; setTimeout(() => loadLargeRespText(f, 'raw', undefined, { silent: true }), 0); }
    return renderRespRawText(f);
  }
  if(state.respTab === 'intercept') return renderInterceptorPanel(f, 'resp');
  if(state.respTab === 'earlyHint') return renderEarlyHintTab(f);
  if(state.respTab === 'setCookie') return renderRespSetCookie(f);
  if(state.respTab === 'console')   return renderConsoleTab(f, 'resp');

  const plan = respBodyPlan(f);
  const body = f.respBody || '';
  const view = currentRespViewKey(f);
  const hasB64Early = !!((f._respBytes instanceof Uint8Array && f._respBytes.length) || f.respBodyBase64);
  const omitEarly = String(f.respBodyOmitted || '');
  const noSpoolOmitted = !f.respBodyFile && (omitEarly === 'large_binary' || omitEarly === 'spool_failed' || omitEarly === 'spool_evicted' || omitEarly === 'binary_type' || omitEarly === 'too_large');
  const hasRespPayload = !!(body || hasB64Early || f.respBodyFile || (typeof isRespBodyLite === 'function' && isRespBodyLite(f)));
  // 响应体超过 2MiB 时不自动渲染，改为灰字提示并支持双击按需加载。
  // 只拦确实存在可读正文/落盘文件的文本类子视图；已跳过落盘或无正文的二进制下载不得落入文本闸门。
  if((view === 'json' || view === 'tree' || view === 'raw') && hasRespPayload && !noSpoolOmitted && autoRespBodyReadable(f) && respPartial(f) && !f._largeBodyLoaded && !f._largeLoading && !f._partialTried && !respBodyOver(f, LARGE_BODY_MAX)){ f._partialTried = true; setTimeout(() => loadLargeRespText(f, state.respTab === 'raw' ? 'raw' : 'body', undefined, { silent: true }), 0); }
  if((view === 'json' || view === 'tree' || view === 'raw') && hasRespPayload && !noSpoolOmitted && !f._largeBodyLoaded && respBodyOver(f, LARGE_BODY_MAX)){
    return `<div class="det-scroll">${largeTextGateHTML('respLargeBody', QI18N.t('df.dblclick_big_text'))}</div>`;
  }
  // 图片视图不依赖 respBody —— 二进制经 JSON 序列化会被 U+FFFD 破坏，它走 respBodyBase64 或 /body/decoded
  if(view === 'image') return renderImageView(f);
  // ?lite=1 剥离了大响应体：非图片视图按需拉取（gRPC/Protobuf 等服务端解码视图跳过整份 /body/decoded）
  const _ctRespEarly = f.respContentType || headerVal(f.respHeaders, 'content-type') || '';
  const _skipLiteForServerDec = view === 'decoded' && typeof isServerDecodedCT === 'function' && isServerDecodedCT(_ctRespEarly, f, 'resp');
  if(isRespBodyLite(f) && !_skipLiteForServerDec){
    if(f._respBodyLoadErr){
      return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('dr.load_resp_body_fail', { msg: f._respBodyLoadErr }))}</div></div>`;
    }
    ensureRespBodyLoaded(f, { needBytes: view === 'hex' || view === 'multiparts' || view === 'decoded' })
      .then(() => { const cur = typeof resolveCurrentDetailFlow === 'function' ? resolveCurrentDetailFlow(f, 'resp') : (state._detailCache === f ? f : null); if(cur){ if(window.QDetail && typeof window.QDetail.renderSide === 'function') window.QDetail.renderSide('resp', cur); else renderDetailBody(cur); } })
      .catch(() => { const cur = typeof resolveCurrentDetailFlow === 'function' ? resolveCurrentDetailFlow(f, 'resp') : (state._detailCache === f ? f : null); if(cur){ if(window.QDetail && typeof window.QDetail.renderSide === 'function') window.QDetail.renderSide('resp', cur); else renderDetailBody(cur); } });
    return `<div class="det-scroll"><div class="img-loading" aria-busy="true">${esc(QI18N.t('dr.loading_resp_body'))}</div></div>`;
  }
  // ：响应体也能解析表单（urlencoded / multipart），与请求侧同构
  if(view === 'urlencode' || view === 'multiparts'){
    if(plan.spec) return kvRenderTable(plan.spec, f, 'resp');
    return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('df.no_form_fields'))}</div></div>`;
  }
  const _ctRespV = f.respContentType || headerVal(f.respHeaders, 'content-type') || '';
  if(view === 'decoded') return renderDecodedBody(f._respBytes || f.respBodyBase64, body, _ctRespV, 'resp', f);
  const hasB64 = !!((f._respBytes instanceof Uint8Array && f._respBytes.length) || f.respBodyBase64);
  if(!body && !hasB64){
    // 内存副本为空但完整字节已落盘（二进制/超限）⇒ Hex 直接读文件前 256KB
    if(view === 'hex' && f.respBodyFile){
      return `<div class="det-scroll"><div class="hex-view-inner" data-bodyfile-hex="${esc(f.id)}"></div>`
        + `<div class="u-muted-pad6">${esc(QI18N.t('dr.raw_file_256k'))}</div></div>`;
    }
    if(f.isWebSocket){
      return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('di.ws_resp_hint'))}</div></div>`;
    }
    if(f.tunnel){
      return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('di.tunnel_resp_hint'))}</div></div>`;
    }
    if(Number(f.statusCode) === 204){
      return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('di.resp_204'))}</div></div>`;
    }
    if(String(f.method || '').toUpperCase() === 'HEAD'){
      return `<div class="det-scroll"><div class="empty-hdr">${esc(QI18N.t('di.resp_head'))}</div></div>`;
    }
    const omit = String(f.respBodyOmitted || '');
    const omitText = omit === 'large_binary' ? QI18N.t('di.omit_large_binary_short')
      : omit === 'spool_evicted' ? QI18N.t('di.omit_evicted_short')
      : omit === 'spool_failed' ? QI18N.t('di.omit_spool_short')
      : omit === 'binary_type' ? QI18N.t('di.omit_bin_short')
      : omit === 'too_large' ? QI18N.t('di.omit_large_short')
      : QI18N.t('di.empty_resp_body');
    return `<div class="det-scroll"><div class="empty-hdr">${omitText}</div></div>`;
  }
  const wrapped = isSideWrapped('resp');
  const wrapCls = wrapped ? ' wrap' : '';
  const _forceRespV = typeof isForceTextEnabled === 'function' && isForceTextEnabled(f, 'resp');
  const _bytesRespV = (f._respBytes instanceof Uint8Array) ? f._respBytes.subarray(0, 8192) : firstBytes(f.respBodyBase64, 8192);
  let _respTextV = body;
  if(!_respTextV && _forceRespV && hasB64){
    const _rawV = (f._respBytes instanceof Uint8Array) ? f._respBytes : (f.respBodyBase64 ? bytesFromBase64(f.respBodyBase64) : null);
    if(_rawV && _rawV.length && typeof decodeBodyBytes === 'function') _respTextV = decodeBodyBytes(_rawV, _ctRespV);
  }
  const _clsRespV = classifyBody(_respTextV, _bytesRespV, _ctRespV, f.url, { forceText: _forceRespV });
  let inner;
  if(view === 'hex'){
    inner = renderHexView((f._respBytes instanceof Uint8Array) ? f._respBytes : (f.respBodyBase64 ? bytesFromBase64(f.respBodyBase64) : body));
  }
  else if(view === 'tree') inner = renderJSONView(_respTextV, { bytes: _bytesRespV, ct: _ctRespV, url: f.url, id: f.id, part: 'resptree', wrap: wrapped, side: 'resp', forceText: _forceRespV, isTruncated: !!(f.respTruncated || (typeof isRespBodyPreview === 'function' && isRespBodyPreview(f))) });
  else if(view === 'raw') inner = renderRawView(_respTextV, _clsRespV.lang, { bytes: _bytesRespV, ct: _ctRespV, url: f.url, id: f.id, part: 'respraw', wrap: wrapped, side: 'resp', forceText: _forceRespV });
  else inner = renderJSONView(_respTextV, { bytes: _bytesRespV, ct: _ctRespV, url: f.url, id: f.id, part: 'respjson', wrap: wrapped, side: 'resp', forceText: _forceRespV, isTruncated: !!(f.respTruncated || (typeof isRespBodyPreview === 'function' && isRespBodyPreview(f))) });
  return `<div class="det-scroll${wrapCls}">${inner}</div>`;
}
