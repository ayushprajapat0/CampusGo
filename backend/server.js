import express from 'express'
const app = express()
import 'dotenv/config'
import http from 'http'
import { Server } from 'socket.io'
import jwt from 'jsonwebtoken'
import { connectToMongoDB } from './configs/db.js'
import transportManagerRoutes from "./routes/transportManagerRoutes.js";
import driverRoutes from "./routes/driverRoutes.js";
import routeRoutes from "./routes/routeRoutes.js"
import busRoutes from "./routes/busRoutes.js";
import assignmentRoutes from "./routes/assignmentRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import webRoutes from "./routes/webRoutes.js";

import cors from 'cors';
app.use(cors({
    origin: '*',
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
}));

import Assignment from './models/Assignment.js'
import LiveLocation from './models/LiveLocation.js'
import Bus from './models/Bus.js'
import User from './models/Users.js'

const port = process.env.PORT || 5000;

app.use(express.json())
await connectToMongoDB();

app.use("/api/transport-managers", transportManagerRoutes);
app.use("/api/drivers", driverRoutes);
app.use("/api/routes", routeRoutes);
app.use("/api/bus", busRoutes);
app.use("/api/assignments", assignmentRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/web", webRoutes);
import trackingRoutes from './routes/trackingRoutes.js'
app.use('/api/tracking', trackingRoutes);

const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST'],
        credentials: false,
    },
});

// Expose io via app in case other modules need it
app.set('io', io);

// Socket authentication middleware using same JWT secret as HTTP
io.use(async (socket, next) => {
    try {
        const token = socket.handshake.auth?.token;

        if (!token) {
            // Allow unauthenticated (public) sockets for passenger view-only tracking
            socket.data.role = 'PUBLIC';
            return next();
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // JWT payload for this project: { user: { id, userId, role } }
        const userId = decoded.user?.userId;

        if (!userId) return next(new Error('Invalid token payload'));

        const user = await User.findOne({ userId }).select('userId role isActive');

        if (!user) return next(new Error('User not found'));
        if (!user.isActive) return next(new Error('User inactive'));

        socket.data.userId = user.userId;
        socket.data.role = user.role;

        next();
    } catch (err) {
        next(new Error('Invalid authentication token'));
    }
});

io.on('connection', (socket) => {
    console.log('Socket connected:', socket.id, socket.data.userId, socket.data.role);

    const handleDriverStop = async (driverId) => {
        try {
            if (!driverId) return;
            const assignment = await Assignment.findOne({ driverId });
            if (!assignment) return;

            const { busId, routeId } = assignment;
            await LiveLocation.deleteMany({ busId });

            const stopPayload = {
                busId,
                routeId,
                driverId,
                isLive: false,
                message: 'No live location for this bus or route',
            };

            io.to(`bus:${busId}`).emit('bus:stopped', stopPayload);
            io.to(`${driverId}_${routeId}`).emit('bus:stopped', stopPayload);
            console.log(`Driver ${driverId} stopped sharing location. LiveLocation cleared for bus ${busId}`);
        } catch (error) {
            console.error('handleDriverStop failed:', error);
        }
    };

    // DRIVER: auto-join their named room on connect and start emitting location
    if (socket.data.role === 'DRIVER') {
        // Pre-join rooms once assignment is known so the room exists before first update
        Assignment.findOne({ driverId: socket.data.userId }).then((assignment) => {
            if (assignment) {
                const roomName = `${socket.data.userId}_${assignment.routeId}`;
                socket.join(roomName);
                socket.join(`bus:${assignment.busId}`);
                console.log(`Driver ${socket.data.userId} joined rooms: ${roomName}, bus:${assignment.busId}`);
            }
        }).catch(() => {});

        socket.on('driver:location', async (payload) => {
            try {
                const { latitude, longitude, speed, heading, timestamp } = payload || {};

                if (
                    !Number.isFinite(latitude) ||
                    !Number.isFinite(longitude) ||
                    latitude < -90 ||
                    latitude > 90 ||
                    longitude < -180 ||
                    longitude > 180
                ) {
                    return socket.emit('tracking:error', { message: 'Invalid GPS coordinates' });
                }

                // Resolve assignment for this driver
                const assignment = await Assignment.findOne({ driverId: socket.data.userId });

                if (!assignment) {
                    return socket.emit('tracking:error', { message: 'No active bus assignment for driver' });
                }

                const busId = assignment.busId;
                const routeId = assignment.routeId;
                const driverId = socket.data.userId;

                // Room name: driverId_routeId
                const roomName = `${driverId}_${routeId}`;

                // Ensure socket is in both rooms
                socket.join(roomName);
                socket.join(`bus:${busId}`);

                const locationDoc = {
                    busId,
                    routeId,
                    driverId,
                    location: { type: 'Point', coordinates: [longitude, latitude] },
                    speed: Number.isFinite(speed) ? speed : null,
                    heading: Number.isFinite(heading) ? heading : null,
                    updatedAt: new Date(),
                };

                await LiveLocation.findOneAndUpdate(
                    { busId },
                    { $set: locationDoc },
                    { upsert: true, runValidators: true }
                );

                const locationPayload = {
                    busId,
                    routeId,
                    driverId,
                    latitude,
                    longitude,
                    speed: locationDoc.speed,
                    heading: locationDoc.heading,
                    timestamp: timestamp || Date.now(),
                    isLive: true,
                };

                // Broadcast to bus room (busId-based) and driver-route room (driverId_routeId)
                io.to(`bus:${busId}`).emit('bus:location', locationPayload);
                io.to(roomName).emit('bus:location', locationPayload);
            } catch (error) {
                console.error('Location processing failed:', error);
            }
        });

        socket.on('driver:stop_location', async () => {
            console.log('Driver stopped location:', socket.data.userId);
            await handleDriverStop(socket.data.userId);
        });

        socket.on('disconnect', async (reason) => {
            console.log('Driver disconnected:', socket.id, socket.data.userId, reason);
            // Only stop if no other active socket exists for this driver
            const hasOtherDriverSockets = Array.from(io.sockets.sockets.values()).some(
                (s) => s.id !== socket.id && s.data?.userId === socket.data.userId && s.data?.role === 'DRIVER'
            );
            if (!hasOtherDriverSockets) {
                await handleDriverStop(socket.data.userId);
            }
        });
    }

    // PASSENGER/WEB: join bus room by busId to receive live updates
    socket.on('tracking:join', async ({ busId }) => {
        try {
            if (!busId) return socket.emit('tracking:error', { message: 'busId required' });

            const bus = await Bus.findOne({ busId });
            if (!bus) {
                socket.emit('bus:stopped', { busId, isLive: false, message: 'No live location for this bus or route' });
                return socket.emit('tracking:error', { message: 'Bus not found' });
            }

            socket.join(`bus:${busId}`);

            // Send the latest known location immediately on join
            const latest = await LiveLocation.findOne({ busId });
            if (latest) {
                socket.emit('bus:location', {
                    busId: latest.busId,
                    routeId: latest.routeId,
                    driverId: latest.driverId,
                    latitude: latest.location.coordinates[1],
                    longitude: latest.location.coordinates[0],
                    speed: latest.speed,
                    heading: latest.heading,
                    updatedAt: latest.updatedAt,
                    isLive: true,
                });
            } else {
                socket.emit('bus:stopped', {
                    busId,
                    isLive: false,
                    message: 'No live location for this bus or route',
                });
            }
        } catch (error) {
            console.error('tracking:join failed:', error);
            socket.emit('tracking:error', { message: 'Failed to join tracking room' });
        }
    });

    // PASSENGER/WEB: join by routeId — finds the bus on that route and joins its room
    socket.on('tracking:join_route', async ({ routeId }) => {
        try {
            if (!routeId) return socket.emit('tracking:error', { message: 'routeId required' });

            // Find assignment for this route to get the busId
            const assignment = await Assignment.findOne({ routeId });
            if (!assignment) {
                socket.emit('bus:stopped', {
                    routeId,
                    isLive: false,
                    message: 'No live location for this bus or route',
                });
                return socket.emit('tracking:error', { message: 'No bus assigned to this route' });
            }

            const busId = assignment.busId;
            socket.join(`bus:${busId}`);

            // Also join the driverId_routeId room
            const roomName = `${assignment.driverId}_${routeId}`;
            socket.join(roomName);

            // Send latest known location immediately
            const latest = await LiveLocation.findOne({ busId });
            if (latest) {
                socket.emit('bus:location', {
                    busId: latest.busId,
                    routeId: latest.routeId,
                    driverId: latest.driverId,
                    latitude: latest.location.coordinates[1],
                    longitude: latest.location.coordinates[0],
                    speed: latest.speed,
                    heading: latest.heading,
                    updatedAt: latest.updatedAt,
                    isLive: true,
                });
            } else {
                socket.emit('bus:stopped', {
                    busId,
                    routeId,
                    isLive: false,
                    message: 'No live location for this bus or route',
                });
            }
        } catch (error) {
            console.error('tracking:join_route failed:', error);
            socket.emit('tracking:error', { message: 'Failed to join route tracking room' });
        }
    });

    socket.on('disconnect', (reason) => {
        console.log('Socket disconnected:', socket.id, reason);
    });
});

server.listen(port, '0.0.0.0', () => {
    console.log(`Server running on port ${port}`);
});