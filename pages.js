(() => {
  // Pages serves the release snapshot. GitHub Actions maintains the current
  // posts on main, including between Pages deployments.
  const latest = 'https://raw.githubusercontent.com/psuedoharm/hxrmless-site/main/'
  async function currentPosts(name,signal) {
    const response = await fetch(latest+'posts.json',{signal,cache:'no-store',credentials:'omit'})
    if (!response.ok) return null
    const data = await response.json()
    return {posts:data[name], stale:data.unavailable?.includes(name), source:data.shortsOnly && name==='youtube'?'YouTube Shorts':name}
  }
  const networks = {
    tiktok: ['TikTok', 'https://www.tiktok.com/@hxrm_less', 27.5],
    youtube: ['YouTube', 'https://www.youtube.com/@hxrm_less', 22.4],
    instagram: ['Instagram', 'https://www.instagram.com/hxrm_less/', 17.9]
  }
  const invite = 'https://discord.gg/Ddhaj2aSVB'
  const feed = document.querySelector('#feed')
  const stories = feed.querySelector('.stories')
  const status = feed.querySelector('#feed-status')
  const notice = document.querySelector('#notice')
  const template = document.querySelector('#story')
  const dateFormat = new Intl.DateTimeFormat('en-US', {
    month:'short', day:'numeric', year:'numeric', timeZone:'America/Chicago'
  })
  let noticeTimer
  async function copyLink() {
    clearTimeout(noticeTimer)
    let copied = false
    try {
      await navigator.clipboard.writeText(invite)
      copied = true
    } catch {
      const field = document.createElement('input')
      field.value = invite
      field.readOnly = true
      notice.textContent = 'Copy this invite and paste it in your browser'
      notice.append(field)
      notice.hidden = false
      field.select()
      try { copied = document.execCommand('copy') } catch {}
      if (!copied) return
    }
    notice.textContent = 'Copied link - paste in your browser!'
    notice.hidden = false
    noticeTimer = setTimeout(() => { notice.hidden = true }, 3400)
  }
  {
    const button = poster.querySelector('.discord')
    button.title = 'Copy Discord invite'
    button.addEventListener('click', copyLink)
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') notice.hidden = true
  })
  document.addEventListener('pointerdown', e => {
    if (!notice.contains(e.target)) notice.hidden = true
  })

  // Prime the printed fallback without contacting three platforms on every home visit.
  const snapshots = fetch('posts.json').then(r => r.json()).catch(() => ({}))
  const recent = new Map()
  const storageKey = name => 'hxrmless:pages:v1:' + name
  function lastGood(name) {
    if (!recent.has(name)) {
      try {
        const stored = JSON.parse(localStorage.getItem(storageKey(name)))
        if (stored?.posts?.length === 3) recent.set(name, stored)
      } catch {}
    }
    return recent.get(name)
  }

  let route, controller, timer, rendered
  function render(name, result, backup) {
    const previous = lastGood(name)?.posts || []
    const posts = result.posts.map(post => {
      const match = backup.find(p => p.id === post.id)
      if (!/^[a-zA-Z0-9_-]{8,22}$/.test(post.id) || !['jpg','webp','png'].some(ext=>post.image === 'cover-'+name+'-'+post.id+'.'+ext)) {
        throw Error('Unexpected cover')
      }
      const known = previous.find(p => p.id === post.id)
      return {
        ...post,
        date: post.date || known?.date || match?.date,
        url: match?.url || post.url,
        image: post.image
      }
    })
    const signature = JSON.stringify(posts)

    if (rendered === signature && !stories.querySelector('.no-image')) return posts
    const focused = document.activeElement.closest('.story')?.href
    const cards = posts.map(post => {
      const card = template.content.firstElementChild.cloneNode(true)
      const url = new URL(post.url)
      if (url.origin !== new URL(networks[name][1]).origin) throw Error('Unexpected post URL')
      card.href = url.href
      const img = card.querySelector('img')
      img.onerror = () => {
        img.parentElement.classList.add('no-image')
        img.hidden = true
      }
      img.src = backup.some(p=>p.image===post.image) ? post.image : latest+post.image
      const time = card.querySelector('time')
      if (post.date) {
        time.dateTime = post.date
        time.textContent = dateFormat.format(new Date(post.date))
      } else time.textContent = result.source === 'YouTube Shorts' ? 'YouTube Short' : 'YouTube video'
      // Mix type at the word level so live captions stay readable at small sizes.
      const title = post.title || ''
      const first = document.createElement('strong')
      first.textContent = title.split(/\s/,1)[0]
      card.querySelector('b').append(first,title.slice(first.textContent.length))
      return card
    })
    stories.replaceChildren(...cards)
    if (focused) (cards.find(c => c.href === focused) || cards[0]).focus({preventScroll:true})
    rendered = signature
    paperTurn.prepare(feed)
    return posts
  }

  async function refresh(name) {
    if (name === 'home' || document.hidden || controller) return
    clearTimeout(timer)
    controller = new AbortController()
    const {signal} = controller
    const request = currentPosts(name,signal).catch(() => null)
    const backup = (await snapshots)[name] || []
    if (signal.aborted) return
    const stored = lastGood(name)
    try {
      if (!rendered && (stored || backup.length)) {
        render(name, stored || {posts:backup}, backup)
      }
      const result = await request
      if (signal.aborted) return
      if (result?.posts?.length !== 3) throw Error('Feed unavailable')
      const posts = render(name, result, backup)
      if (posts) {
        const updated = {...result, posts}
        recent.set(name, updated)
        try { localStorage.setItem(storageKey(name), JSON.stringify(updated)) } catch {}
      }
      status.textContent = result.stale ? 'Saved posts' : result.source === 'YouTube Shorts' ? 'Shorts only' : ''
    } catch {
      status.textContent = rendered ? 'Saved posts' : 'Feed unavailable'
    } finally {
      if (!signal.aborted) {
        controller = null
        timer = setTimeout(() => refresh(name), 60000)
      }
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh(route)
  })
  window.addEventListener('pageshow', e => {
    if (e.persisted) refresh(route)
  })

  function navigate() {
    const key = location.hash.slice(1).toLowerCase()
    const next = Object.hasOwn(networks,key) ? key : 'home'
    if (route === next) return
    const first = !route
    clearTimeout(timer)
    controller?.abort()
    controller = null
    notice.hidden = true
    if (!first) paperTurn.rip(route === 'home' ? poster : feed)
    route = next
    poster.hidden = route !== 'home'
    feed.hidden = !poster.hidden
    rendered = ''
    stories.replaceChildren()
    if (poster.hidden) {
      const [label,url,size] = networks[route]
      feed.style.setProperty('--title-size',size+'cqw')
      feed.style.setProperty('--stretch',21/size)
      const lettering = poster.querySelector('nav a[href="#'+route+'"] img')
      feed.querySelector('.profile span').replaceChildren(lettering.cloneNode())
      feed.querySelector('.profile').href = url
      feed.querySelector('.handle').href = url

      status.textContent = ''
      document.title = label+' · HXRMLESS'
      refresh(route)
    } else {
      document.title = 'HXRMLESS'
      paperTurn.prepare(poster)
    }
    resetSweep()
    if (!first) {
      const current = poster.hidden ? feed : poster
      current.tabIndex = -1
      current.focus({preventScroll:true})
      window.scrollTo(0,0)
    }
  }
  window.addEventListener('hashchange', navigate)
  navigate()
})()

