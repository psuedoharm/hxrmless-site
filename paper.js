// Fold the printed page in 3D. The browser still lays out all the type and photos.
const paperTurn = (() => {
  const duration = 1000
  const assets = new Map()
  const ready = new Map()
  const pending = new WeakMap()
  const canvas = document.createElement('canvas')
  canvas.className = 'rip-stage'
  canvas.setAttribute('aria-hidden','true')
  let renderer, active, resizeTimer
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const stackedLayout = matchMedia('(max-aspect-ratio: 6/5)')
  // An SVG foreignObject can decode successfully on mobile while losing the
  // images and fitting the whole layout into just one quadrant of the texture.
  // Keep phone pages in the browser's normal layout, including in landscape.
  const touch = matchMedia('(any-pointer: coarse)')
  const useLeaves = () => stackedLayout.matches || touch.matches || navigator.maxTouchPoints > 0
  const clamp = x => Math.max(0,Math.min(1,x))
  const smooth = x => clamp(x)**2 * (3 - 2*clamp(x))
  const asURL = blob => new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
  function embed(url) {
    if (!assets.has(url)) {
      assets.set(url,fetch(url).then(r => {
        if (!r.ok) throw Error('Missing print asset')
        return r.blob()
      }).then(asURL).catch(e => { assets.delete(url); throw e }))
    }
    return assets.get(url)
  }
  const nextPaint = () => new Promise(resolve=>requestAnimationFrame(resolve))
  // Include just the active media rules. The SVG viewport is the size of
  // the page, which may have a different aspect ratio from the browser.
  function activeCSS(rules) {
    let out = ''
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) {
        if (matchMedia(rule.conditionText).matches) out += activeCSS(rule.cssRules)
      } else if (rule instanceof CSSStyleRule) out += rule.cssText + '\n'
    }
    return out
  }
  // Only the three-column layout puts a photo in the path of the tear.
  // In stacked rows all three photos stay printed on the left sheet.
  function loosePhoto(sheet) {
    return stackedLayout.matches ? null : sheet.querySelector('.story:nth-child(2) .thumb')
  }
  async function print(sheet,rect,photoOnly) {
    const copy = sheet.cloneNode(true)
    copy.querySelector('h1 .flash')?.remove()
    loosePhoto(copy)?.classList.add('loose')
    const imgs = Array.from(copy.querySelectorAll('img'))
    const [stock,font] = await Promise.all([
      embed('paper.png'),embed('anton.ttf'),
      ...imgs.map(async e => {
        if (e.hidden) e.remove()
        else e.src = await embed(e.src)
      })
    ])
    copy.removeAttribute('tabindex')
    copy.style.removeProperty('--x')
    copy.style.removeProperty('--y')
    const markup = new XMLSerializer().serializeToString(copy)
    let css = Array.from(document.styleSheets,s => activeCSS(s.cssRules)).join('\n')
    css = css.replace(/url\([^)]*paper\.png["']?\)/g,'none')
    css += '\n@font-face{font-family:Anton;src:url("'+font+'") format("truetype")}'
    css += '\nmain,main:after,figure i,.scrap:before,.thumb:after{background-image:url("'+stock+'")}#home,#feed{width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;margin:0!important}*{transition:none!important}'
    css += photoOnly ? 'main{visibility:hidden;background:none}main:after{display:none}.loose{visibility:visible}' : '.loose{visibility:hidden}'
    const ratio = Math.min(devicePixelRatio,2,1900/Math.max(rect.width,rect.height))
    const width = Math.round(rect.width * ratio), height = Math.round(rect.height * ratio)
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+rect.width+' '+rect.height+'">'+
      '<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%"><style><![CDATA['+css+']]></style>'+markup+'</div></foreignObject></svg>'
    const image = new Image()
    image.src = await asURL(new Blob([source],{type:'image/svg+xml'}))
    await image.decode()
    const layer = document.createElement('canvas')
    layer.width = width
    layer.height = height
    const ctx = layer.getContext('2d')
    ctx.drawImage(image,0,0,width,height)
    // A single opaque corner cannot rule out a partial desktop raster.
    if (!photoOnly) {
      const probe = document.createElement('canvas')
      probe.width = probe.height = 16
      const sample = probe.getContext('2d')
      sample.drawImage(layer,0,0,16,16)
      const pixels = sample.getImageData(0,0,16,16).data
      for (let i=3;i<pixels.length;i+=4) {
        if (pixels[i]<200) throw Error('Incomplete paper surface')
      }
    }
    return layer
  }

  function pageKey(sheet,rect) {
    return [rect.width,rect.height,innerWidth,innerHeight,sheet.innerText,...Array.from(sheet.querySelectorAll('img'),img=>img.src)].join('|')
  }
  function middleBox(sheet,rect) {
    const bounds=loosePhoto(sheet)?.getBoundingClientRect()
    return bounds && {
      x:(bounds.left + bounds.width/2-rect.left)/rect.width,
      y:(bounds.top + bounds.height/2-rect.top)/rect.height,
      w:bounds.width/rect.width, h:bounds.height/rect.height
    }
  }
  async function prepare(sheet) {
    if (!sheet || reducedMotion.matches || sheet.hidden || useLeaves()) return
    const ticket = {}
    pending.set(sheet,ticket)
    try {
      // Printing large photos while the page is moving can cost a frame.
      // Download in parallel, then let the current turn finish before painting.
      const images=Array.from(sheet.querySelectorAll('img'),e=>e.src)
      await Promise.allSettled([...images,'paper.png','anton.ttf'].map(embed))
      while(active && pending.get(sheet)===ticket && !sheet.hidden) await nextPaint()
      await document.fonts.ready
      await nextPaint()
      if (pending.get(sheet)!==ticket || sheet.hidden || useLeaves()) return
      renderer ??= setup()
      if (!renderer) return
      const rect = sheet.getBoundingClientRect()
      const key = pageKey(sheet,rect)
      if (ready.get(sheet)?.key === key) return
      const mid = middleBox(sheet,rect)
      const [surface,cutout] = await Promise.all([print(sheet,rect,false),mid && print(sheet,rect,true)])
      if (pending.get(sheet)!==ticket || sheet.hidden || useLeaves()) return
      const old = ready.get(sheet)
      const paper = renderer.texture(surface)
      const printTex = cutout && renderer.texture(cutout)
      if (old) renderer.discard(old)
      ready.set(sheet,{key,paper,printTex,mid})
      // Only the current set of cover images needs to remain in memory.
      const keep = new Set(['paper.png','anton.ttf',...Array.from(document.querySelectorAll('#home img,#feed img'),e=>e.src)])
      for (const url of assets.keys()) if (!keep.has(url)) assets.delete(url)
    } catch (err) {
      console.warn('Using the lightweight page turn.',err.message)
    }
  }

  // Both halves and any loose print use the same fracture.
  function tearPath(mid,stacked) {
    const rows = 2048
    const bytes = new Uint8Array(rows*4)
    const random = () => Math.random()-.5
    const drift = random()*.085
    const phase = random()*1.3
    const wave = y => .032*Math.sin(y*6.8+phase) + .011*Math.sin(y*15-1.5) + drift*(y-.5)
    const base = stacked ? .5 : mid ? mid.x-wave(mid.y) : .574+random()*.055
    const guide = y => base + wave(y)
    const offsets = new Float32Array(rows)
    for (let span=128;span>=1;span/=2) {
      let a=random(), b=random()
      for (let i=0;i<rows;i++) {
        if (i%span===0) {a=b;b=random()}
        offsets[i] += (a+(b-a)*(i%span)/span)*.0025*Math.pow(span,.49)
      }
    }
    const xAt = y => guide(y) + offsets[Math.min(rows-1,Math.floor(clamp(y)*rows))]
    // The fracture is shared, but the ink pulls away independently on each
    // side. Long patches of exposed stock taper down to fine individual hairs.
    function strip() {
      const out = new Float32Array(rows).fill(.41)
      for (const [step,amount] of [[190,.69],[67,.42],[24,.30],[8,.21],[3,.12],[1,.09]]) {
        let a=random(), b=random()
        for (let i=0;i<rows;i++) {
          if(i%step===0) {a=b;b=random()}
          out[i]+=(a+(b-a)*(i%step)/step)*amount
        }
      }
      return out.map(v=>Math.pow(clamp(v),1.24))
    }
    const left=strip(), right=strip()
    for (let i=0;i<rows;i++) {
      const y = i/(rows-1)
      const value = Math.round(clamp(xAt(y))*65535)
      bytes.set([value>>8,value&255,Math.round(255*left[i]),Math.round(255*right[i])],4*i)
    }
    const exposed=(side,y)=>(side<0?left:right)[Math.min(rows-1,Math.floor(clamp(y)*rows))]
    return {bytes,guide,xAt,exposed,rows}
  }

  // Long pulls, momentary resistance at tough fibers, then a clean release.
  function progress(t) {
    const f = Math.min(1,t/.695)
    return f*(.64+.36*f) + Math.sin(f*Math.PI)*(.022*Math.sin(13*f)+.009*Math.sin(29*f))
  }
  const vertex = `#version 300 es
  precision highp float;
  in vec2 grid;
  uniform vec2 viewport, size, origin, tip;
  uniform vec2 shadowRay;
  uniform sampler2D stock;
  uniform vec4 photo;
  uniform float side, leave, drop, fallTime, bend;
  uniform bool loose, shadow, fromLight;
  out vec2 uv, paperUV;
  out vec3 norm, lightPos;
  out float relief;

  mat2 rot(float a) { float c=cos(a),s=sin(a); return mat2(c,s,-s,c); }
  void main(){
    uv=grid;
    if(loose) uv=photo.xy+(grid-.5)*photo.zw*1.25;
    // Match the centered CSS background. Paper fibers stay put as the page rolls.
    vec2 coverage=size/vec2(textureSize(stock,0));
    paperUV=.5+(uv-.5)*coverage/max(coverage.x,coverage.y);
    vec3 p=vec3(uv*size,0.);
    vec3 n=vec3(0.,0.,1.);
    float w=size.x, h=size.y;
    if(loose) {
      // The photograph is stiff. Its free edge first pivots at the tape,
      // then the two pieces conserve spin on separate ballistic paths.
      float hand=side<0. ? 1. : -1.;
      vec2 hinge=(photo.xy+vec2(side*.24,-.42)*photo.zw)*size;
      vec3 local=p-vec3(hinge,0.);
      float yaw=-.64*drop + hand*fallTime*2.9;
      float pitch=hand*.18*drop+fallTime*(side<0.?3.4:5.4);
      float roll=-side*.115*drop+fallTime*(side<0.?-2.75:3.6);
      local.xz=rot(-yaw)*local.xz;
      local.yz=rot(pitch)*local.yz;
      local.xy=rot(roll)*local.xy;
      n.xz=rot(-yaw)*n.xz;
      n.yz=rot(pitch)*n.yz;
      n.xy=rot(roll)*n.xy;
      p=vec3(hinge,0.)+local;
      p.x+=side*w*(.022*drop+fallTime*(side<0.?.40:.53));
      p.y+=h*(.013*drop+fallTime*(.07+5.7*fallTime));
      p.z+=w*(.035*drop+fallTime*(side<0.?.44:.12));
    } else {
      // Roll each half about a diagonal cylinder. The arc length is the
      // exact original distance on the page, so the ink never stretches.
      // Both ripped edges lift toward the camera. The right corner bends
      // farther down the page, over a broader arc than the left corner.
      bool right=side>0.;
      vec2 axis=normalize(vec2(-side,-(right?1.12:.76)*w/h));
      float distanceAlong=max(0.,dot(p.xy-tip,axis));
      float radius=w*(right?.245:.188);
      float angle=min(distanceAlong/radius, (right?2.10:2.36)*bend);
      float tail=distanceAlong-radius*angle;
      float across=radius*sin(angle)+tail*cos(angle);
      float depth=radius*(1.-cos(angle))+tail*sin(angle);
      p.xy+=axis*(across-distanceAlong);
      p.z=depth;
      n=vec3(-axis*sin(angle),cos(angle));
      // Small dents in the original sheet break up the cylindrical silhouette.
      float tooth=textureLod(stock,paperUV,2.8).g-textureLod(stock,paperUV,5.8).g;
      p+=n*(w*.059*tooth*smoothstep(.08,.9,angle));
      // Keep the leading edges lifted as they exit at different angles.
      float turn=leave*(right?.39:-.58);
      float swivel=leave*(right?.19:-.32);
      p.xy-=size*.5;
      p.xz=rot(-turn)*p.xz;
      p.xy=rot(swivel)*p.xy;
      n.xz=rot(-turn)*n.xz;
      n.xy=rot(swivel)*n.xy;
      p.xy+=size*.5;
      p.x+=side*leave*(.66*viewport.x+.59*w);
      p.y+=leave*h*(side<0.?.14:-.09);
      p.z+=leave*w*(right?.20:.23);
    }
    relief=p.z/w;
    norm=n;
    // Project each curled lip outward from the tear onto its own sheet.
    lightPos=vec3(.5+((p.xy+shadowRay*p.z)/size-.5)/1.3, .5-.5*relief);
    if(fromLight) {
      gl_Position=vec4(2.*lightPos-1.,1.);
      return;
    }
    if(shadow) {
      float altitude=abs(p.z)+(loose? w*(.015+fallTime*.12):0.);
      p.xy+=(loose?vec2(-.10,.14):shadowRay*.29)*altitude;
      p.z*=.38;
    }
    float focus=2.1*max(w,h*.64);
    float perspective=1.-p.z/focus;
    vec2 screen=2.*(origin+p.xy)/viewport-1.;
    gl_Position=vec4(screen.x,-screen.y,-p.z/(2.*w),perspective);
  }`
  const fragment = `#version 300 es
  precision highp float;
  uniform sampler2D art, edge, stock;
  uniform highp sampler2D depthMap;
  uniform bool loose, shadow, fromLight;
  uniform float side, front, open, fallTime;
  uniform vec2 size;
  uniform vec2 shadowRay;
  in vec2 uv, paperUV;
  in vec3 norm, lightPos;
  in float relief;
  out vec4 color;
  float castShadow() {
    if(any(lessThan(lightPos.xy,vec2(0.)))||any(greaterThan(lightPos.xy,vec2(1.)))) return 0.;
    // Bilinear filtering on the depth comparisons keeps the outline sharp
    // while avoiding stair steps when the sheet moves.
    ivec2 res=textureSize(depthMap,0);
    vec2 pos=lightPos.xy*vec2(res)-.5;
    ivec2 a=clamp(ivec2(floor(pos)),ivec2(0),res-2);
    vec2 f=fract(pos);
    vec4 depths=vec4(texelFetch(depthMap,a,0).r,
      texelFetch(depthMap,a+ivec2(1,0),0).r,
      texelFetch(depthMap,a+ivec2(0,1),0).r,
      texelFetch(depthMap,a+ivec2(1,1),0).r);
    vec4 blocked=smoothstep(.002,.0035,lightPos.z-depths);
    return mix(mix(blocked.x,blocked.y,f.x),mix(blocked.z,blocked.w,f.x),f.y);
  }
  void main() {
    vec4 fiber=texture(edge,vec2(.5,uv.y));
    float cut=dot(fiber.rg,vec2(256.,1.))/257.;
    float offset=side*(uv.x-cut);
    float torn=smoothstep(-.008,.02,front-uv.y);
    float width=side<0.?fiber.b:fiber.a;
    float pulp=torn*(.6/size.x+width*(.013+3.4/size.x))*(loose?.78:1.);
    float margin=torn*(.00055+.0015*width);
    if (offset < -margin) discard;
    if(fromLight) return;
    if(shadow) {
      float gap=abs(relief);
      float strength=loose ? .29/(1.+fallTime*6.) : .35*smoothstep(.001,.045,gap)/(1.+gap*2.8);
      float feather=.003+gap*.14;
      float border=min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y));
      float fade=smoothstep(-.001,feather,min(border,offset));
      if(loose) {
        float penumbra=1.5+gap*size.x*.105;
        fade*=textureLod(art,uv,log2(penumbra)).a;
      }
      color=vec4(.145,.096,.058,strength*fade);
      return;
    }
    vec4 ink=texture(art,uv);
    if(loose && ink.a<.01) discard;
    // Separate the stock's fine pulp from its larger creases. The surface
    // normals come from that same texture, with no moving noise or gloss.
    vec3 n=normalize(norm);
    bool reverse=!gl_FrontFacing;
    if (reverse) n=-n;
    vec2 texel=1./vec2(textureSize(stock,0));
    vec3 paper=texture(stock,paperUV,-.38).rgb;
    float local=textureLod(stock,paperUV,3.8).g;
    float tooth=clamp(paper.g-local,-.12,.12);
    float ridge=clamp(local-.865,-.072,.06);
    vec2 slope=vec2(
      texture(stock,paperUV+vec2(1.45*texel.x,0.)).g,
      texture(stock,paperUV+vec2(0.,1.45*texel.y)).g)-paper.gg;
    float rolled=loose ? .26 : smoothstep(.007,.19,abs(relief)+.24*(1.-abs(n.z)));
    vec3 bump=vec3(slope*3.9,0.);
    vec3 rough=normalize(n+rolled*(bump-n*dot(bump,n)));
    vec3 lit=ink.rgb;
    if (reverse) {
      lit=vec3(.927,.882,.796)+tooth*1.8+ridge*1.35;
      lit*=.967+.033*ink.rgb;
    } else {
      lit*=1.+rolled*(.93*tooth+.35*ridge);
    }
    if(offset+margin<pulp) {
      lit=vec3(.997,.986,.957)*(.991+tooth+ridge*.5);
    }
    vec3 sun=normalize(vec3(loose?.36:-side*.36,-.48,1.));
    float key=dot(rough,sun);
    float light=.68+.32*clamp((key+.32)/(sun.z+.32),0.,1.04);
    float shade=loose ? 0. : castShadow()*smoothstep(.025,.24,dot(n,normalize(vec3(-shadowRay,1.))));
    vec3 shaded=lit*light*(1.-vec3(.39,.415,.44)*shade);
    color=vec4(mix(lit,shaded,smoothstep(.0,.08,open)),ink.a);
  }`

  function setup() {
    const gl = canvas.getContext('webgl2',{antialias:true,alpha:true,premultipliedAlpha:true})
    if (!gl) return null
    gl.frontFace(gl.CW)
    const program = gl.createProgram()
    for (const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
      const s=gl.createShader(type)
      gl.shaderSource(s,source)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
      gl.attachShader(program,s)
      gl.deleteShader(s)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
    gl.useProgram(program)
    const loc = {}
    for (let i=0;i<gl.getProgramParameter(program,gl.ACTIVE_UNIFORMS);i++) {
      const name=gl.getActiveUniform(program,i).name
      loc[name]=gl.getUniformLocation(program,name)
    }
    const points=[],indices=[]
    const nx=72,ny=104
    for (let iy=0;iy<=ny;iy++) {
      for (let ix=0;ix<=nx;ix++) {
        points.push(ix/nx,iy/ny)
        if (ix<nx && iy<ny) {
          const k=iy*(nx+1)+ix
          indices.push(k,k+1,k+nx+1, k+nx+1,k+1,k+nx+2)
        }
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(points),gl.STATIC_DRAW)
    const attr=gl.getAttribLocation(program,'grid')
    gl.enableVertexAttribArray(attr)
    gl.vertexAttribPointer(attr,2,gl.FLOAT,false,0,0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(indices),gl.STATIC_DRAW)
    function texture(source,path) {
      const tex=gl.createTexture()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D,tex)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,path?gl.LINEAR:gl.LINEAR_MIPMAP_LINEAR)
      if(path) gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,path.rows,0,gl.RGBA,gl.UNSIGNED_BYTE,path.bytes)
      else {
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source)
        gl.generateMipmap(gl.TEXTURE_2D)
      }
      return tex
    }
    const stockImage = new Image()
    stockImage.src = 'paper.png'
    let stock
    const shadowSize=Math.min(1536,gl.getParameter(gl.MAX_TEXTURE_SIZE))
    const depthMap=gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,depthMap)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,shadowSize,shadowSize)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
    const lightBuffer=gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER,lightBuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,depthMap,0)
    gl.drawBuffers([gl.NONE])
    gl.readBuffer(gl.NONE)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) return null
    gl.bindFramebuffer(gl.FRAMEBUFFER,null)
    function start(page,rect,path) {
      if (gl.isContextLost() || !stockImage.naturalWidth) return
      stock ??= texture(stockImage)
      const line=texture(null,path)
      const density=Math.min(2,devicePixelRatio,1920/Math.max(innerWidth,innerHeight))
      canvas.width=Math.round(innerWidth*density)
      canvas.height=Math.round(innerHeight*density)
      gl.viewport(0,0,canvas.width,canvas.height)
      gl.uniform2f(loc.viewport,innerWidth,innerHeight)
      gl.uniform2f(loc.size,rect.width,rect.height)
      gl.uniform2f(loc.origin,rect.left,rect.top)
      gl.uniform1i(loc.art,0)
      gl.uniform1i(loc.edge,1)
      gl.uniform1i(loc.stock,2)
      gl.uniform1i(loc.depthMap,3)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D,line)
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_2D,stock)
      gl.activeTexture(gl.TEXTURE0)
      const {mid}=page
      let release=0
      if (mid) {
        gl.uniform4f(loc.photo,mid.x,mid.y,mid.w,mid.h)
        while (release<.695 && progress(release)<mid.y+mid.h*.46) release+=.002
      }
      gl.depthFunc(gl.LEQUAL)
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
      const tall=clamp(rect.height/rect.width-1)
      const split=path.guide(mid?.y ?? 0)
      function draw(t) {
        const front=progress(t)
        // The broader right fold hits the outside edge first. Direct its
        // remaining shadow down the sheet so it keeps the left fold's reach.
        const spill=Math.max(0,front*(.62+.48*tall)-(1-split))
        const reach=Math.min(.79+.17*tall, .55-.12*tall+spill*(1.5-.18*tall))
        const rightX=.26+.02*tall-.08*smooth(spill/.14)*(1-tall)
        const free=clamp((t-.675)/.325)
        const extra=clamp((t-.695)/.305)
        gl.depthMask(true)
        gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
        gl.uniform1f(loc.open,t)
        gl.uniform1f(loc.front,front)
        gl.uniform1f(loc.bend,smooth(t/.53))
        gl.uniform1f(loc.leave,free*free*(1.45-.45*free))
        gl.uniform2f(loc.tip,path.guide(front)*rect.width,(front+.12*extra)*rect.height)
        function layer(loose,shadow) {
          gl.uniform1i(loc.loose,loose)
          gl.uniform1i(loc.shadow,shadow)
          gl.bindTexture(gl.TEXTURE_2D,loose?page.printTex:page.paper)
          if (shadow) {
            gl.disable(gl.DEPTH_TEST)
            gl.enable(gl.BLEND)
          } else {
            if (loose) gl.clear(gl.DEPTH_BUFFER_BIT)
            gl.enable(gl.DEPTH_TEST)
            if (loose) gl.enable(gl.BLEND)
            else gl.disable(gl.BLEND)
          }
          for (const side of [1,-1]) {
            const when=release+(side<0 ? -.009 : .047)
            const fall=Math.max(0,t-when)
            gl.uniform1f(loc.drop,smooth((t-when+.145)/.17))
            gl.uniform1f(loc.fallTime,fall)
            gl.uniform1f(loc.side,side)
            if (side<0) gl.uniform2f(loc.shadowRay,-.36,.48)
            else gl.uniform2f(loc.shadowRay,rightX,reach)
            gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_SHORT,0)
          }
        }
        // Use the same mesh, displacement and torn outline seen by the camera.
        // Only the sheet participates in self-shadowing, not the falling photo.
        gl.activeTexture(gl.TEXTURE3)
        gl.bindTexture(gl.TEXTURE_2D,null)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindFramebuffer(gl.FRAMEBUFFER,lightBuffer)
        gl.viewport(0,0,shadowSize,shadowSize)
        gl.clear(gl.DEPTH_BUFFER_BIT)
        gl.uniform1i(loc.fromLight,true)
        layer(false,false)
        gl.uniform1i(loc.fromLight,false)
        gl.bindFramebuffer(gl.FRAMEBUFFER,null)
        gl.viewport(0,0,canvas.width,canvas.height)
        gl.activeTexture(gl.TEXTURE3)
        gl.bindTexture(gl.TEXTURE_2D,depthMap)
        gl.activeTexture(gl.TEXTURE0)
        layer(false,true)
        layer(false,false)
        if(mid) {
          layer(true,true)
          layer(true,false)
        }
      }
      return {draw,dispose(){gl.deleteTexture(line)}}
    }
    return {start,texture,discard(page){
      gl.deleteTexture(page.paper)
      if (page.printTex) gl.deleteTexture(page.printTex)
    }}
  }

  // Each side is an intact, full-size page. Only the masks and the backs of
  // the folds move until the fracture reaches the bottom of the page.
  function foldedLeaves(sheet,rect,path,mid) {
    const {width:w,height:h}=rect
    const stage = document.createElement('div')
    stage.className='rip-stage'
    stage.inert=true
    stage.setAttribute('aria-hidden','true')
    const folds=[]
    const rows=Math.min(900,Math.ceil(h))
    const ys=Array.from({length:rows+1},(_,i)=>i/rows)
    const position={width:w+'px',height:h+'px',top:rect.top+'px',left:rect.left+'px'}
    const part=(parent,name)=>{
      const el=document.createElement('div')
      el.className=name
      parent.append(el)
      return el
    }
    for(const side of [1,-1]) {
      const right=side>0
      const corner=right?'100%':'0%'
      const wing=part(stage,'wing')
      Object.assign(wing.style,position,{transformOrigin:corner+' 90%'})
      const copy=sheet.cloneNode(true)
      copy.querySelector('h1 .flash')?.remove()
      // Subpixel overlap prevents a hairline showing through the unbroken seam.
      const seam=ys.map(y=>(path.xAt(y)*w-side*.6).toFixed(2)+'px '+(y*h).toFixed(2)+'px')
      const shape='polygon('+corner+' 0,'+seam.join(',')+','+corner+' 100%)'
      copy.classList.add('leaf')
      Object.assign(copy.style,{width:w+'px',height:h+'px',top:0,left:0,clipPath:shape})
      wing.append(copy)
      if (mid) {
        const loose=copy.cloneNode(true)
        loose.classList.add('loose-only')
        Object.assign(loose.style,position)
        loose.style.transformOrigin=mid.x*100+'% '+mid.y*100+'%'
        loosePhoto(copy).style.visibility='hidden'
        stage.append(loose)
        const release = side<0 ? .53 : .59
        const pose=(x,y,angle,yaw) => 'translate3d('+side*x+'px,'+y+'px,38px) rotateZ('+angle+'deg) rotateY('+yaw+'deg)'
        loose.animate([
          {transform:pose(0,0,0,0),offset:0},
          {transform:pose(0,0,0,0),offset:release-.13},
          {transform:pose(.03*rect.width,6,-5*side,-25),offset:release,easing:'cubic-bezier(.36,.04,.72,.44)'},
          {transform:pose(.22*rect.width,rect.height*.88,side*65,-85)}
        ],{duration,fill:'forwards'})
      }
      const shade=part(copy,'cast')
      const back=part(wing,'fold')
      shade.style.clipPath=back.style.clipPath=shape
      const bend=part(back,'bend')
      const pulp=part(back,'fibers')
      const inner=ys.map(y=>{
        const width=.8+path.exposed(side,y)*(.013*w+3.4)
        return (path.xAt(y)*w+side*width).toFixed(2)+'px '+(y*h).toFixed(2)+'px'
      })
      pulp.style.clipPath='polygon('+seam.concat(inner.reverse()).join(',')+')'

      // Reflect the torn corner across a moving diagonal. Its shadow projects
      // a little farther onto the printed face and stays clipped to that face.
      const k=(right?1.12:.76)*w/h
      const angle=Math.atan2(-k,-side)
      const far=side*4*w+'px'
      const matrix=(distance,amount)=>{
        const scale=(1+amount)/(1+k*k)
        const cross=-scale*side*k
        return 'matrix('+[1-scale,cross,cross,1-scale*k*k,scale*side*distance,scale*k*distance].join(',')+')'
      }
      folds.push((x,y,leave)=>{
        const d=side*x+k*y
        wing.style.clipPath='polygon('+far+' 0,'+side*d+'px 0,'+side*(d-k*h)+'px 100%,'+far+' 100%)'
        back.style.transform=matrix(d,right?.74:.68)
        shade.style.transform=matrix(d,right?1.12:1.06)
        bend.style.transform='translate('+x+'px,'+y+'px) rotate('+angle+'rad)'
        if (leave>0) {
          wing.style.transform='translate3d('+side*leave*innerWidth*1.12+'px,'+leave*h*(right?-.09:.14)+'px,'+leave*w*.22+'px) rotateZ('+leave*(right?14:-22)+'deg) rotateY('+leave*(right?34:-42)+'deg)'
        }
      })
    }
    return {stage,draw(t){
      const front=progress(t)
      const leave=clamp((t-.675)/.325)**2
      for (const fold of folds) fold(path.guide(front)*w,(front+.12*leave)*h,leave)
    }}
  }
  function rip(sheet) {
    active?.()
    if (reducedMotion.matches || !sheet.animate) return
    const rect = sheet.getBoundingClientRect()
    const page=!useLeaves() && ready.get(sheet)
    const usable=page && page.key===pageKey(sheet,rect)
    const mid=usable?page.mid:middleBox(sheet,rect)
    const path=tearPath(mid,stackedLayout.matches)
    const turn=(usable && renderer.start(page,rect,path)) || foldedLeaves(sheet,rect,path,mid)
    const stage=turn.stage || canvas
    document.body.append(stage)
    const width=innerWidth
    let frameId
    const stop=()=>{
      cancelAnimationFrame(frameId)
      stage.remove()
      turn.dispose?.()
      active=null
    }
    active=stop
    const start=performance.now()
    const frame=now=>{
      const t=clamp((now-start)/duration)
      if (t===1 || document.hidden || reducedMotion.matches || innerWidth!==width) return stop()
      turn.draw(t)
      frameId=requestAnimationFrame(frame)
    }
    frame(start)
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden) active?.()})
  window.addEventListener('resize',()=>{
    clearTimeout(resizeTimer)
    resizeTimer=setTimeout(()=>prepare(document.querySelector('body > main:not([hidden])')),90)
  })
  return {prepare,rip}
})()

