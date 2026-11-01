import Bus from '../models/Bus.js'
import Route from '../models/Route.js'
import Assignment from '../models/Assignment.js'
import LiveLocation from '../models/LiveLocation.js'

export const searchTracking = async (req, res) => {
  try {
    const q = (req.query.q || '').toString().trim();

    if (!q) {
      return res.status(400).json({ success: false, message: 'Query required' });
    }

    const results = [];

    // Search by exact or partial busNo (case-insensitive)
    const buses = await Bus.find({ busNo: { $regex: q, $options: 'i' } }).select('busId busNo').lean();

    for (const b of buses) {
      const assignment = await Assignment.findOne({ busId: b.busId }).lean();
      const route = assignment ? await Route.findOne({ routeId: assignment.routeId }).select('routeId name').lean() : null;
      const live = await LiveLocation.findOne({ busId: b.busId }).select('_id').lean();

      results.push({
        busId: b.busId,
        busNo: b.busNo,
        routeId: route?.routeId ?? null,
        routeName: route?.name ?? null,
        isLive: !!live,
      });
    }

    // If no bus matches, try searching routes by name
    if (!results.length) {
      const routes = await Route.find({ name: { $regex: q, $options: 'i' } }).select('routeId name').lean();

      for (const r of routes) {
        // find assignments for this route
        const assignments = await Assignment.find({ routeId: r.routeId }).select('busId').lean();

        for (const a of assignments) {
          const bus = await Bus.findOne({ busId: a.busId }).select('busId busNo').lean();
          if (!bus) continue;
          const live = await LiveLocation.findOne({ busId: bus.busId }).select('_id').lean();

          results.push({
            busId: bus.busId,
            busNo: bus.busNo,
            routeId: r.routeId,
            routeName: r.name,
            isLive: !!live,
          });
        }
      }
    }

    return res.status(200).json({ success: true, count: results.length, data: results });
  } catch (error) {
    console.error('Search tracking error:', error);
    return res.status(500).json({ success: false, message: 'Search failed' });
  }
}

export const getBusLocation = async (req, res) => {
  try {
    const { busId } = req.params;

    const latest = await LiveLocation.findOne({ busId }).lean();

    if (!latest) {
      return res.status(404).json({ success: false, isLive: false, message: 'No live location for this bus or route' });
    }

    return res.status(200).json({ success: true, isLive: true, data: {
      busId: latest.busId,
      routeId: latest.routeId,
      driverId: latest.driverId,
      latitude: latest.location.coordinates[1],
      longitude: latest.location.coordinates[0],
      speed: latest.speed,
      heading: latest.heading,
      updatedAt: latest.updatedAt,
    }});
  } catch (error) {
    console.error('Get bus location error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch location' });
  }
}
