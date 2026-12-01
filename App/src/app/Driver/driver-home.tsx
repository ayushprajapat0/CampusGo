import { useRouter } from 'expo-router';
import * as Location from 'expo-location';
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { io, Socket } from 'socket.io-client';

import { NavGOLogo } from '@/assets/assets';
import { apiRequest } from '@/utils/api';
import { getToken, getUser } from '@/utils/authStorage';

// The socket server URL is the base URL without the /api suffix
const SOCKET_URL = (
  process.env.EXPO_PUBLIC_API_URL || 'https://campus-go-flame.vercel.app/api'
).replace(/\/api\/?$/, '');

type DriverProfile = {
  userId: string;
  name: string;
  role: 'DRIVER' | 'TRANSPORT_MANAGER';
};

type AssignmentData = {
  bus?: {
    busId?: string;
    busNo?: string;
    registrationNo?: string;
  };
  route?: {
    routeId?: string;
    name?: string;
    description?: string;
  };
};

export default function DriverHomeScreen() {
  const router = useRouter();
  const [locationText, setLocationText] = useState('Location not started');
  const [driverName, setDriverName] = useState('Loading...');
  const [driverId, setDriverId] = useState('Loading...');
  const [assignedBus, setAssignedBus] = useState('Unassigned');
  const [assignedRoute, setAssignedRoute] = useState('Unassigned');
  const [isTrackingLocation, setIsTrackingLocation] = useState(false);

  const locationSubscriptionRef = useRef<Location.LocationSubscription | null>(null);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    let isMounted = true;

    const fetchDriverDetails = async () => {
      try {
        const storedUser = await getUser();
        if (!isMounted) return;
        if (storedUser?.name) setDriverName(storedUser.name);
        if (storedUser?.userId) setDriverId(storedUser.userId);

        const driverResponse = await apiRequest<{ success: boolean; data: DriverProfile }>(
          '/drivers/me'
        );
        if (!isMounted) return;
        if (driverResponse.success && driverResponse.data) {
          setDriverName(driverResponse.data.name || storedUser?.name || 'Driver');
          setDriverId(driverResponse.data.userId || storedUser?.userId || 'N/A');
        }

        const assignmentResponse = await apiRequest<{
          success: boolean;
          data?: AssignmentData;
        }>('/assignments/my');
        if (!isMounted) return;

        if (assignmentResponse.success && assignmentResponse.data) {
          const currentBus = assignmentResponse.data.bus;
          const currentRoute = assignmentResponse.data.route;

          if (currentBus) {
            const busLabel = currentBus.busNo || currentBus.busId || 'Bus';
            const regNo = currentBus.registrationNo ? ` (${currentBus.registrationNo})` : '';
            setAssignedBus(`${busLabel}${regNo}`);
          } else {
            setAssignedBus('Unassigned');
          }

          if (currentRoute) {
            setAssignedRoute(currentRoute.name || currentRoute.routeId || 'Unassigned');
          } else {
            setAssignedRoute('Unassigned');
          }
        }
      } catch (error: unknown) {
        if (!isMounted) return;
        const message = error instanceof Error ? error.message : 'Failed to fetch driver details';
        Alert.alert('Error', message);
      }
    };

    void fetchDriverDetails();

    return () => {
      isMounted = false;
    };
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (locationSubscriptionRef.current) {
        locationSubscriptionRef.current.remove();
        locationSubscriptionRef.current = null;
      }
      if (socketRef.current) {
        socketRef.current.emit('driver:stop_location');
        socketRef.current.disconnect();
        socketRef.current = null;
      }
    };
  }, []);

  const handleStopTracking = () => {
    // Stop location watch
    if (locationSubscriptionRef.current) {
      locationSubscriptionRef.current.remove();
      locationSubscriptionRef.current = null;
    }

    // Disconnect socket and inform server that live sharing stopped
    if (socketRef.current) {
      socketRef.current.emit('driver:stop_location');
      socketRef.current.disconnect();
      socketRef.current = null;
    }

    setIsTrackingLocation(false);
    setLocationText('Location stopped');
    Alert.alert('Tracking Stopped', 'Live location sharing has been stopped.');
  };

  const handleStartTracking = async () => {
    if (isTrackingLocation) {
      handleStopTracking();
      return;
    }

    try {
      // 1. Request location permission
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission Denied', 'Location permission is required to share your live location.');
        return;
      }

      // 2. Get the auth token (same token used for HTTP requests)
      const token = await getToken();
      if (!token) {
        Alert.alert('Auth Error', 'Please log in again to start tracking.');
        return;
      }

      // 3. Connect to Socket.IO with JWT auth
      const socket = io(SOCKET_URL, {
        transports: ['websocket'],
        auth: { token },
      });
      socketRef.current = socket;

      // 4. Wait for connection with proper timeout cleanup
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Socket connection timed out'));
        }, 8000);

        socket.once('connect', () => {
          clearTimeout(timeout);
          resolve();
        });

        socket.once('connect_error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });

      // 5. Handle server-side tracking errors
      socket.on('tracking:error', (err: { message: string }) => {
        console.warn('Socket tracking error:', err.message);
        Alert.alert('Tracking Error', err.message);
      });

      // 6. Get current position to show immediately
      const current = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });

      const { latitude, longitude } = current.coords;
      setLocationText(`Lat: ${latitude.toFixed(5)}\nLng: ${longitude.toFixed(5)}`);
      setIsTrackingLocation(true);

      // Emit initial position
      socket.emit('driver:location', {
        latitude,
        longitude,
        speed: current.coords.speed,
        heading: current.coords.heading,
        timestamp: current.timestamp,
      });

      // 7. Start continuous location watch and emit every update
      const subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.High,
          timeInterval: 5000,   // emit every 5 s
          distanceInterval: 10, // or every 10 m moved
        },
        (loc) => {
          const { latitude: lat, longitude: lng, speed, heading } = loc.coords;
          setLocationText(`Lat: ${lat.toFixed(5)}\nLng: ${lng.toFixed(5)}`);

          socket.emit('driver:location', {
            latitude: lat,
            longitude: lng,
            speed,
            heading,
            timestamp: loc.timestamp,
          });
        }
      );

      locationSubscriptionRef.current = subscription;

      Alert.alert(
        'Tracking Started',
        `Live location is now being shared.\nLat: ${latitude.toFixed(5)}, Lng: ${longitude.toFixed(5)}`
      );
    } catch (error) {
      // Clean up on failure
      if (locationSubscriptionRef.current) {
        locationSubscriptionRef.current.remove();
        locationSubscriptionRef.current = null;
      }
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setIsTrackingLocation(false);

      const message = error instanceof Error ? error.message : 'Unable to start tracking.';
      Alert.alert('Tracking Error', message);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.container}>
        {/* Logo */}
        <View style={styles.logoContainer}>
          <NavGOLogo width={150} height={65} />
        </View>

        {/* Page Title */}
        <Text style={styles.pageTitle}>Driver Dashboard</Text>

        {/* Driver Information */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Driver Information</Text>

          <View style={styles.infoRow}>
            <Text style={styles.label}>Name</Text>
            <Text style={styles.value}>{driverName}</Text>
          </View>

          <View style={styles.infoRow}>
            <Text style={styles.label}>Driver ID</Text>
            <Text style={styles.value}>{driverId}</Text>
          </View>

          <View style={styles.infoRow}>
            <Text style={styles.label}>Assigned Bus</Text>
            <Text style={styles.value}>{assignedBus}</Text>
          </View>

          <View style={styles.infoRow}>
            <Text style={styles.label}>Assigned Route</Text>
            <Text style={styles.value}>{assignedRoute}</Text>
          </View>
        </View>

        {/* Live Location */}
        <View style={styles.locationCard}>
          <Text style={styles.sectionTitle}>Live Location</Text>

          {/* Status indicator */}
          <View style={styles.statusRow}>
            <View style={[styles.statusDot, isTrackingLocation ? styles.statusDotActive : styles.statusDotInactive]} />
            <Text style={[styles.statusText, isTrackingLocation ? styles.statusTextActive : styles.statusTextInactive]}>
              {isTrackingLocation ? 'Broadcasting live location' : 'Not broadcasting'}
            </Text>
          </View>

          <View style={styles.locationBox}>
            <Text style={styles.locationText}>{locationText}</Text>
          </View>

          <Pressable
            style={({ pressed }) => [
              styles.locationButton,
              pressed ? styles.locationButtonPressed : undefined,
              isTrackingLocation ? styles.locationButtonActive : undefined,
            ]}
            onPress={handleStartTracking}
          >
            <Text style={isTrackingLocation ? styles.locationButtonTextActive : styles.locationButtonText}>
              {isTrackingLocation ? 'Stop Sharing Location' : 'Start Sharing Location'}
            </Text>
          </Pressable>
        </View>

        {/* Back */}
        <Pressable style={styles.backButton} onPress={() => router.push('/')}>
          <Text style={styles.backButtonText}>Back to Home</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#ffffff',
  },

  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 20,
  },

  logoContainer: {
    alignItems: 'center',
    marginBottom: 8,
  },

  pageTitle: {
    fontSize: 22,
    fontWeight: '500',
    color: '#1d68bd',
    textAlign: 'center',
    marginBottom: 20,
  },

  card: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#d1d5db',
    padding: 18,
    marginBottom: 16,
  },

  locationCard: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#d1d5db',
    padding: 18,
  },

  sectionTitle: {
    fontSize: 18,
    fontWeight: '500',
    color: '#1d68bd',
    marginBottom: 14,
  },

  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    minHeight: 45,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#e5e7eb',
  },

  label: {
    fontSize: 14,
    color: '#475569',
    flex: 1,
  },

  value: {
    fontSize: 14,
    fontWeight: '600',
    color: '#000000',
    flex: 1.5,
    textAlign: 'right',
  },

  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },

  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },

  statusDotActive: {
    backgroundColor: '#16a34a',
  },

  statusDotInactive: {
    backgroundColor: '#94a3b8',
  },

  statusText: {
    fontSize: 13,
    fontWeight: '500',
  },

  statusTextActive: {
    color: '#16a34a',
  },

  statusTextInactive: {
    color: '#94a3b8',
  },

  locationBox: {
    minHeight: 65,
    borderWidth: 1,
    borderColor: '#000000',
    justifyContent: 'center',
    paddingHorizontal: 12,
    marginBottom: 14,
  },

  locationText: {
    fontSize: 14,
    lineHeight: 21,
    color: '#000000',
  },

  locationButton: {
    height: 50,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#1d68bd',
    justifyContent: 'center',
    alignItems: 'center',
  },

  locationButtonPressed: {
    backgroundColor: '#1d68bd',
  },

  locationButtonActive: {
    backgroundColor: '#dc2626',
    borderColor: '#dc2626',
  },

  locationButtonText: {
    color: '#1d68bd',
    fontSize: 16,
    fontWeight: '500',
  },

  locationButtonTextActive: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '500',
  },

  backButton: {
    marginTop: 20,
    alignItems: 'center',
  },

  backButtonText: {
    color: '#1d68bd',
    fontSize: 15,
  },
});
