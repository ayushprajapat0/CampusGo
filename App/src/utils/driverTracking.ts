import * as Location from 'expo-location'
import { io, Socket } from 'socket.io-client'

const API_URL = (
  process.env.EXPO_PUBLIC_API_URL || 'https://campus-go-flame.vercel.app/api'
).replace(/\/api\/?$/, '')

let socket: Socket | null = null
let locationSubscription: Location.LocationSubscription | null = null

export async function startDriverTracking(accessToken: string) {
  const { status } = await Location.requestForegroundPermissionsAsync()

  if (status !== 'granted') {
    throw new Error('Location permission is required')
  }

  socket = io(API_URL, {
    transports: ['websocket'],
    auth: {
      token: accessToken,
    },
  })

  await new Promise<void>((resolve, reject) => {
    if (!socket) return reject(new Error('socket init failed'))

    socket.once('connect', () => resolve())
    socket.once('connect_error', (err) => reject(err))
  })

  locationSubscription = await Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.High,
      timeInterval: 5000,
      distanceInterval: 10,
    },
    (loc) => {
      const { coords, timestamp } = loc

      socket?.emit('driver:location', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        speed: coords.speed,
        heading: coords.heading,
        timestamp,
      })
    }
  )

  return () => stopDriverTracking()
}

export function stopDriverTracking() {
  locationSubscription?.remove()
  locationSubscription = null

  socket?.disconnect()
  socket = null
}

export default {
  startDriverTracking,
  stopDriverTracking,
}
