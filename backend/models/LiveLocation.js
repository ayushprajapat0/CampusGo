import mongoose from "mongoose";

const liveLocationSchema = new mongoose.Schema(
  {
    busId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },

    routeId: {
      type: String,
      required: true,
      index: true,
      trim: true,
    },

    driverId: {
      type: String,
      required: true,
      trim: true,
    },

    location: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },
      coordinates: {
        type: [Number],
        required: true,
      },
    },

    speed: {
      type: Number,
      default: null,
    },

    heading: {
      type: Number,
      default: null,
    },

    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

liveLocationSchema.index({ location: "2dsphere" });

const LiveLocation = mongoose.model("LiveLocation", liveLocationSchema);

export default LiveLocation;
