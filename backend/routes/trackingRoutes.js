import express from 'express'
import { searchTracking, getBusLocation } from '../controllers/trackingController.js'

const router = express.Router()

router.get('/search', searchTracking)
router.get('/buses/:busId', getBusLocation)

export default router
