import {api} from './feeds.mjs'
import {readFile,writeFile,rename,unlink} from 'node:fs/promises'
import {existsSync} from 'node:fs'

const data=JSON.parse(await readFile('posts.json','utf8'))
const networks=['tiktok','instagram','youtube']
const unavailable=[]
const oldCovers=networks.flatMap(n=>data[n].map(p=>p.image))

async function getPost(network,post) {
  if (!/^[a-zA-Z0-9_-]{8,22}$/.test(post.id)) throw Error('Unexpected post')
  const known=data[network].find(p=>p.id===post.id)
  if (known?.image && existsSync(known.image)) {
    return {...known,title:post.title,date:post.date||known.date}
  }
  const response=await api(post.image)
  const ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[response.headers.get('content-type')]
  if (!response.ok || !ext) throw Error('Cover unavailable')
  const bytes=new Uint8Array(await response.arrayBuffer())
  if (bytes.length<200 || bytes.length>8000000) throw Error('Unexpected cover size')
  const image='cover-'+network+'-'+post.id+'.'+ext
  await writeFile(image,bytes)
  return {...post,image}
}

for (const name of networks) {
  try {
    const response=await api('/api/'+name)
    const feed=await response.json()
    if (!response.ok || feed.stale || feed.posts?.length!==3) throw Error('No complete feed')
    const next=[]
    for (const post of feed.posts) next.push(await getPost(name,post))
    if (name==='youtube') {
      if (feed.source==='YouTube Shorts') data.shortsOnly=true
      else delete data.shortsOnly
    }
    data[name]=next
    console.log(name,feed.source,next.map(p=>p.id).join(' '))
  } catch {
    unavailable.push(name)
    console.warn('::warning::'+name+' unavailable. Retained the last three posts.')
  }
}

if (unavailable.length) data.unavailable=unavailable
else delete data.unavailable
const keep=new Set(networks.flatMap(n=>data[n].map(p=>p.image)))
for (const image of oldCovers) {
  if (!keep.has(image) && /^cover-(instagram|tiktok|youtube)-[\w-]{8,22}\.(jpg|png|webp)$/.test(image) && existsSync(image)) await unlink(image)
}
await writeFile('posts.json.tmp',JSON.stringify(data,null,2)+'\n')
await rename('posts.json.tmp','posts.json')
