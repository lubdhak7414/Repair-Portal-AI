import { createBid as createBidModel, getBidById, getBidsByBooking, getBidsByTechnician, getBidByBookingAndTechnician, updateBid, updateBidsByBooking } from "../models/bid.model.js";
import { getBookingById, updateBooking } from "../models/booking.model.js";
import { getTechnicianByUserId, technicianHasService } from "../models/technician.model.js";
import { getUserById } from "../models/user.model.js";
import { getServiceById } from "../models/service.model.js";
import { positiveInt, text } from "../utils.js";

// Create bid on booking
export const createBid = async (req, res) => {
    try {
        const { booking, bidAmount, message, estimatedDuration } = req.body;
        const technician = req.user.id; // never taken from the request body

        // Validate booking
        const existingBooking = getBookingById(booking);

        if (!existingBooking || !['pending', 'bidding'].includes(existingBooking.status.toLowerCase())) {
            return res.status(400).json({
                message: "Booking not available for bidding"
            });
        }

        // Only jobs the customer opened for bids and nobody has been given
        if (!existingBooking.isBidding || existingBooking.technician) {
            return res.status(400).json({ message: "Booking not available for bidding" });
        }
        if (existingBooking.biddingDeadline && new Date(existingBooking.biddingDeadline) < new Date()) {
            return res.status(400).json({ message: "Bidding has closed for this booking" });
        }

        // bookings.technician_id points at the technician profile, so one must exist
        const profile = getTechnicianByUserId(technician);
        if (!profile) {
            return res.status(400).json({
                message: "Complete your technician profile before bidding"
            });
        }

        if (!technicianHasService(profile.id, existingBooking.service)) {
            return res.status(403).json({ message: "You do not offer this service" });
        }

        // Check for existing bid
        const existingBid = getBidByBookingAndTechnician(booking, technician);

        if (existingBid) {
            return res.status(400).json({
                message: "You have already placed a bid on this booking"
            });
        }

        // Create bid
        const bid = createBidModel({
            booking,
            technician,
            bidAmount,
            message,
            estimatedDuration
        });

        // Enrich with related data
        const techUser = getUserById(bid.technician);
        const bookingData = getBookingById(bid.booking);
        bid.technicianData = techUser ? { id: techUser.id, name: techUser.name, picture: techUser.picture, phone: techUser.phone } : null;
        bid.bookingData = bookingData ? { id: bookingData.id, service: bookingData.service, description: bookingData.description } : null;

        res.status(201).json({
            message: "Bid placed successfully",
            bid
        });

    } catch (error) {
        console.error("Create Bid Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Get bids for booking
export const getBookingBids = async (req, res) => {
    try {
        const { bookingId } = req.params;
        const { sortBy = 'bidAmount' } = req.query;

        const booking = getBookingById(bookingId);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Customers see bids on their own booking; technicians see only their own bid
        const seesAll = req.user.role === 'admin' || booking.user === req.user.id;
        if (!seesAll && req.user.role !== 'technician') {
            return res.status(403).json({ message: 'Not authorized to view these bids' });
        }

        const bids = getBidsByBooking(bookingId, { status: 'pending', sortBy })
            .filter(bid => seesAll || bid.technician === req.user.id);

        // Enrich with technician data
        const enrichedBids = bids.map(bid => {
            const techUser = getUserById(bid.technician);
            bid.technicianData = techUser ? { id: techUser.id, name: techUser.name, picture: techUser.picture, phone: techUser.phone } : null;
            return bid;
        });

        res.status(200).json({
            bids: enrichedBids,
            count: enrichedBids.length
        });
    } catch (error) {
        console.error("Get Booking Bids Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Accept bid
export const acceptBid = async (req, res) => {
    try {
        const { bidId } = req.params;

        const bid = getBidById(bidId);

        if (!bid) {
            return res.status(404).json({ message: "Bid not found" });
        }

        // Owner check: must be the booking owner
        const booking = getBookingById(bid.booking);
        if (!booking || booking.user !== req.user.id) {
            return res.status(403).json({ message: 'Not authorized to accept this bid' });
        }

        if (bid.status !== 'pending' || !['pending', 'bidding'].includes(booking.status)) {
            return res.status(400).json({ message: 'This bid can no longer be accepted' });
        }
        const profile = getTechnicianByUserId(bid.technician);
        if (!profile) {
            return res.status(400).json({ message: 'This technician has no profile yet' });
        }
        if (!getUserById(bid.technician)?.is_active) {
            return res.status(400).json({ message: 'This technician is not available' });
        }

        // Reject all other bids for this booking
        updateBidsByBooking(bid.booking, bidId, { status: 'rejected' });

        // Accept the selected bid
        updateBid(bidId, {
            status: 'accepted',
            acceptedAt: new Date().toISOString()
        });

        // Update booking with technician and cost details
        updateBooking(bid.booking, {
            technician: profile.id,
            estimatedCost: bid.bidAmount,
            status: 'accepted'
        });

        res.status(200).json({
            message: "Bid accepted successfully",
            bidId: bid.id
        });
    } catch (error) {
        console.error("Accept Bid Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Get technician's bids
export const getTechnicianBids = async (req, res) => {
    try {
        const { technicianId } = req.params;
        const { status, page, limit } = req.query;

        if (String(req.user.id) !== technicianId) {
            return res.status(403).json({ message: 'Not authorized to view these bids' });
        }

        const technician = getUserById(technicianId);

        if (!technician || technician.role !== 'technician') {
            return res.status(400).json({
                message: "User is not a technician"
            });
        }

        const result = getBidsByTechnician(technicianId, { status: text(status), page: positiveInt(page, 1, 1e6), limit: positiveInt(limit, 10, 100) });
        const profile = getTechnicianByUserId(req.user.id);

        // Enrich bids with booking data
        const enrichedBids = result.bids.map(bid => {
            const bookingData = getBookingById(bid.booking);
            if (bookingData) {
                bookingData.serviceData = getServiceById(bookingData.service);
                const won = bid.status === 'accepted' && bookingData.technician === profile?.id;
                const open = !bookingData.technician && ['pending', 'bidding'].includes(bookingData.status);
                // Once the job is off the market, only its technician sees where it is and what it costs
                if (!won) {
                    delete bookingData.address;
                    delete bookingData.images;
                    if (!open) {
                        delete bookingData.estimatedCost;
                        delete bookingData.finalCost;
                    }
                }
            }
            bid.bookingData = bookingData;
            return bid;
        });

        res.status(200).json({
            bids: enrichedBids,
            totalPages: result.totalPages,
            currentPage: result.currentPage,
            total: result.total
        });
    } catch (error) {
        console.error("Get Technician Bids Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};
