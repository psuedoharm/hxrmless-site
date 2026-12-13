const user='hxrm_less'
const channel='UCi0JZE5YXKCRC9FnbyEmmwg'
const platformURLs={
 youtube:'https://www.youtube.com/feeds/videos.xml?channel_id='+channel,
 tiktok:'https://www.tiktok.com/embed/@'+user,
 instagram:'https://www.instagram.com/'+user+'/embed/'
}
async function request(url,image=false){
 const r=await fetch(url,{signal:AbortSignal.timeout(7500),headers:{'Accept':image?'image/jpeg,image/webp,image/png':'text/html,application/atom+xml,application/xml;q=0.9,*/*;q=0.8','Accept-Language':'en-US,en;q=0.9'}})
 if(!r.ok)throw Error('HTTP '+r.status+' at '+new URL(url).hostname)
 return r
}
function youtube(xml){
 const field=(entry,key)=>entry.split('<'+key+'>')[1].split('</'+key+'>')[0]
 return xml.split('<entry>').slice(1).map(entry=>{
  const id=field(entry,'yt:videoId')
  if(!/^[a-zA-Z0-9_-]{11}$/.test(id)||field(entry,'yt:channelId')!==channel)throw Error('Unexpected YouTube entry')
  const title=field(entry,'title').replace(/&quot;/g,'"').replace(/&apos;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')
  const short=entry.includes('/shorts/'+id)
  return {id,title,date:Date.parse(field(entry,'published')),url:'https://www.youtube.com/'+(short?'shorts/':'watch?v=')+id,covers:['https://i.ytimg.com/vi/'+id+'/hqdefault.jpg']}
 })
}
function tiktok(page){
 const payload=page.split('id="__FRONTITY_CONNECT_STATE__"')[1].split('>').slice(1).join('>').split('</script')[0]
 const posts=JSON.parse(payload).source.data['/embed/@'+user].videoList
 return posts.filter(v=>!v.privateItem&&v.authorUniqueId===user&&/^\d{18,20}$/.test(v.id)).map(v=>({
  id:v.id,title:v.desc,date:Number(BigInt(v.id)>>32n)*1000,
  url:'https://www.tiktok.com/@'+user+(v.height?'/video/':'/photo/')+v.id,covers:[v.coverUrl,v.originCoverUrl].filter(Boolean)
 }))
}
function instagram(page){
 const raw=page.match(/"contextJSON":("(?:[^"\\]|\\.)*")/)[1]
 const profile=JSON.parse(JSON.parse(raw)).context
 if(profile.username!==user)throw Error('Unexpected Instagram profile')
 return profile.graphql_media.map(v=>v.shortcode_media).filter(v=>v.owner?.username===user&&/^[\w-]+$/.test(v.shortcode)).map(v=>({
  id:v.shortcode,title:v.edge_media_to_caption?.edges?.[0]?.node?.text||'Instagram post',date:v.taken_at_timestamp*1000,
  url:'https://www.instagram.com/p/'+v.shortcode+'/',covers:[v.display_url]
 }))
}

// The public Uploads playlist covers videos and Shorts in channel order
// even when the channel's Atom endpoint temporarily returns a 503.
const uploadsId = 'UU'+channel.slice(2)
function uploads(page) {
 const raw = page.match(/var ytInitialData = (\{.+?\});<\/script>/)?.[1]
 if (!raw) throw Error('No public playlist')
 const data = JSON.parse(raw)
 if (!data.metadata?.playlistMetadataRenderer?.androidAppindexingLink?.endsWith('list='+uploadsId)) throw Error('Unexpected playlist')
 const sections = data.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents
 const rows = sections.flatMap(s => s.itemSectionRenderer?.contents || [])
 const posts = []
 for (const row of rows) {
  const video = row.lockupViewModel
  const id = video?.contentId
  const title = video?.metadata?.lockupMetadataViewModel?.title?.content
  if (!title || !/^[\w-]{11}$/.test(id)) continue
  posts.push({id,title,url:'https://www.youtube.com/watch?v='+id,covers:['https://i.ytimg.com/vi/'+id+'/hqdefault.jpg']})
  if (posts.length === 3) return posts
 }
 throw Error('Incomplete Uploads playlist')
}
function shorts(page){
 const list=[...page.matchAll(/"shortsLockupViewModel":\{"entityId":"shorts-shelf-item-([\w-]{11})","accessibilityText":("(?:[^"\\]|\\.)*")/g)]
 return list.map(([,id,title])=>({id,title:JSON.parse(title).replace(/, [\d,.KM]+ views? - play Short$/i,''),url:'https://www.youtube.com/shorts/'+id,covers:['https://i.ytimg.com/vi/'+id+'/hqdefault.jpg']}))
}
const memo=new Map(),pending=new Map()
async function readFeed(network){
 let source=network==='youtube'?'YouTube':'Public profile'
 let list
 try{
  const text=await (await request(platformURLs[network])).text()
  list={tiktok,instagram,youtube}[network](text).filter(p=>Number.isFinite(p.date)).sort((a,b)=>b.date-a.date)
  if(list.length<3)throw Error('Incomplete feed')
 }catch(error){
  if(network!=='youtube')throw error
  try {
   source='YouTube uploads'
   list=uploads(await (await request('https://www.youtube.com/playlist?list='+uploadsId)).text())
  } catch {
   source='YouTube Shorts'
   list=shorts(await (await request('https://www.youtube.com/@'+user+'/shorts')).text())
  }
 }
 const posts=[...new Map(list.map(p=>[p.id,p])).values()].slice(0,3)
 if(posts.length!==3)throw Error('Incomplete feed')
 const feed={source,posts,checked:Date.now()}
 memo.set(network,feed)
 return feed
}
async function current(network){
 const old=memo.get(network)
 if(old && Date.now()-old.checked<60000)return old
 if(!pending.has(network))pending.set(network,readFeed(network).catch(error=>{
  console.warn('Feed unavailable:',network,error.message)
  if(old)return {...old,stale:true}
  throw error
 }).finally(()=>pending.delete(network)))
 return pending.get(network)
}
async function thumbnail(post){
 for(const url of post.covers){
  try{
   const src=new URL(url)
   if(src.protocol!=='https:'||!(/\.(ytimg\.com|cdninstagram\.com|fbcdn\.net|tiktokcdn(-us|-eu)?\.com|tiktokv\.com)$/.test(src.hostname)))continue
   const r=await request(src,true)
   const type=r.headers.get('content-type')?.split(';')[0]
   if(!['image/jpeg','image/webp','image/png'].includes(type))continue
   return new Response(r.body,{headers:{'content-type':type,'cache-control':'public,max-age=86400'}})
  }catch{}
 }
 return new Response(null,{status:502})
}
export async function api(pathname){
 const path=pathname.match(/^\/api\/(tiktok|instagram|youtube)(?:\/([\w-]{8,22}))?$/)
 if(!path)return new Response(null,{status:404})
 const [,network,id]=path
 try{
  const feed=await current(network)
  if(id){
   const post=feed.posts.find(p=>p.id===id)
   return post?thumbnail(post):new Response(null,{status:404})
  }
  const posts=feed.posts.map(p=>({id:p.id,title:p.title.split('#')[0].trim().slice(0,140)||'View post',url:p.url,date:p.date?new Date(p.date).toISOString():null,image:'/api/'+network+'/'+p.id}))
  return Response.json({...feed,posts},{headers:{'Cache-Control':'no-store'}})
 }catch{return Response.json({error:'Feed unavailable'},{status:503})}
}
export default {
 async fetch(req,env){
  const url=new URL(req.url)
  if(!url.pathname.startsWith('/api/'))return env.ASSETS.fetch(req)
  const res=await api(url.pathname)
  if(['https://hxrmless.com','https://www.hxrmless.com'].includes(req.headers.get('Origin'))) {
   res.headers.set('Access-Control-Allow-Origin',req.headers.get('Origin'))
   res.headers.set('Vary','Origin')
  }
  return res
 }
}
