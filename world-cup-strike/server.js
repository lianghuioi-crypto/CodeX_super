const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const PORT = Number(process.env.PORT || 8788)
const ROOT = __dirname
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
}

const clients = new Set()
const rooms = new Map()
let quickWaiting = null

function safePath(urlPath) {
  const clean = decodeURIComponent((urlPath.split('?')[0] || '/').replace(/\/+$/, ''))
  const resolved = path.resolve(ROOT, clean === '' || clean === '/' ? 'web/index.html' : clean.slice(1))
  return resolved.startsWith(ROOT) ? resolved : path.join(ROOT, 'web/index.html')
}

function createRoomId() {
  let id = ''
  do {
    id = Math.random().toString(36).slice(2, 6).toUpperCase()
  } while (rooms.has(id))
  return id
}

function send(socket, data) {
  if (!socket || socket.destroyed) return
  const payload = Buffer.from(JSON.stringify(data))
  const header = payload.length < 126
    ? Buffer.from([0x81, payload.length])
    : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
  socket.write(Buffer.concat([header, payload]))
}

function parseFrame(buffer) {
  if (buffer.length < 6) return null
  const opcode = buffer[0] & 0x0f
  if (opcode === 0x8) return { type: 'close' }
  let length = buffer[1] & 0x7f
  let offset = 2
  if (length === 126) {
    length = buffer.readUInt16BE(offset)
    offset += 2
  } else if (length === 127) {
    return null
  }
  const masked = (buffer[1] & 0x80) !== 0
  if (!masked || buffer.length < offset + 4 + length) return null
  const mask = buffer.slice(offset, offset + 4)
  offset += 4
  const payload = buffer.slice(offset, offset + length)
  for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4]
  try {
    return JSON.parse(payload.toString('utf8'))
  } catch (error) {
    return null
  }
}

function pairPlayers(a, b, roomId) {
  a.peer = b
  b.peer = a
  a.roomId = roomId
  b.roomId = roomId
  send(a, { type: 'matched', roomId, role: 'host', opponentName: b.playerName || '局域网玩家' })
  send(b, { type: 'matched', roomId, role: 'guest', opponentName: a.playerName || '局域网玩家' })
}

function leave(socket) {
  clients.delete(socket)
  if (quickWaiting === socket) quickWaiting = null
  if (socket.roomId && rooms.get(socket.roomId) === socket) rooms.delete(socket.roomId)
  if (socket.peer && !socket.peer.destroyed) {
    send(socket.peer, { type: 'error', message: '对手已离开房间' })
    socket.peer.peer = null
  }
}

function handleMessage(socket, message) {
  socket.playerName = message.name || socket.playerName || '局域网玩家'
  if (message.type === 'createRoom') {
    const roomId = createRoomId()
    socket.roomId = roomId
    rooms.set(roomId, socket)
    send(socket, { type: 'roomCreated', roomId })
  } else if (message.type === 'joinRoom') {
    const roomId = String(message.roomId || '').toUpperCase()
    const host = rooms.get(roomId)
    if (!host || host === socket) {
      send(socket, { type: 'error', message: '没有找到这个房间' })
      return
    }
    rooms.delete(roomId)
    pairPlayers(host, socket, roomId)
  } else if (message.type === 'quickMatch') {
    if (quickWaiting && quickWaiting !== socket && !quickWaiting.destroyed) {
      const host = quickWaiting
      quickWaiting = null
      pairPlayers(host, socket, createRoomId())
    } else {
      quickWaiting = socket
      send(socket, { type: 'roomCreated', roomId: '自由匹配' })
    }
  } else if (message.type === 'shot' && socket.peer) {
    send(socket.peer, { type: 'peerShot', bodyId: message.bodyId, pointer: message.pointer })
  }
}

const server = http.createServer((req, res) => {
  const file = safePath(req.url || '/')
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(data)
  })
})

server.on('upgrade', (req, socket) => {
  if (req.url !== '/ws') {
    socket.destroy()
    return
  }
  const key = req.headers['sec-websocket-key']
  const accept = crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64')
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    ''
  ].join('\r\n'))
  clients.add(socket)
  socket.on('data', (buffer) => {
    const message = parseFrame(buffer)
    if (!message) return
    if (message.type === 'close') {
      socket.end()
      return
    }
    handleMessage(socket, message)
  })
  socket.on('close', () => leave(socket))
  socket.on('error', () => leave(socket))
})

server.listen(PORT, '0.0.0.0', () => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && item.family === 'IPv4' && !item.internal)
    .map((item) => `http://${item.address}:${PORT}/web/index.html`)
  console.log(`World Cup Strike LAN server running on http://127.0.0.1:${PORT}/web/index.html`)
  addresses.forEach((url) => console.log(`LAN: ${url}`))
})
