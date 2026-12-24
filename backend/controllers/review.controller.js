import { createReview as createReviewModel, getReviewByBooking, getReviewById, getTechnicianReviews as getTechnicianReviewsModel, getAllReviewsByTechnician, updateReview, getTechnicianRatingStats } from "../models/review.model.js";
import { getBookingById } from "../models/booking.model.js";
import { updateTechnician, getTechnicianByUserId } from "../models/technician.model.js";
import { getUserById, publicUser } from "../models/user.model.js";
import { positiveInt } from "../utils.js";

// Create review
export const createReview = async (req, res) => {
    try {
        const {
            booking,
            rating,
            comment,
            images,
            wouldRecommend,
            isAnonymous
        } = req.body;

        // Check if booking is completed
        const existingBooking = getBookingById(booking);
        if (!existingBooking || existingBooking.status !== 'completed') {
            return res.status(400).json({
                message: "Can only review completed bookings"
            });
        }

        if (existingBooking.user !== req.user.id) {
            return res.status(403).json({ message: 'Not authorized to review this booking' });
        }
        const user = existingBooking.user;
        const technician = existingBooking.technician;
        if (!technician) {
            return res.status(400).json({ message: 'Booking has no assigned technician' });
        }

        // Check if review already exists
        const existingReview = getReviewByBooking(booking);
        if (existingReview) {
            return res.status(400).json({
                message: "Review already exists for this booking"
            });
        }

        const review = createReviewModel({
            booking,
            user,
            technician,
            rating,
            comment,
            images,
            wouldRecommend,
            isAnonymous
        });

        // Update technician's average rating
        updateTechnicianRating(technician);

        res.status(201).json({
            message: "Review created successfully",
            review
        });
    } catch (error) {
        console.error("Create Review Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Update technician rating helper function
const updateTechnicianRating = (technicianId) => {
    try {
        const reviews = getAllReviewsByTechnician(technicianId);
        const totalRating = reviews.reduce((sum, review) => sum + (review.rating?.overall || 0), 0);
        const averageRating = reviews.length > 0 ? totalRating / reviews.length : 0;

        updateTechnician(technicianId, {
            rating_average: averageRating,
            rating_count: reviews.length
        });
    } catch (error) {
        console.error("Update Technician Rating Error:", error);
    }
};

// Get reviews for technician
export const getTechnicianReviews = async (req, res) => {
    try {
        const { technicianId } = req.params;
        const { page, limit } = req.query;

        const result = getTechnicianReviewsModel(technicianId, {
            isVisible: true,
            page: positiveInt(page, 1, 1e6),
            limit: positiveInt(limit, 10, 100)
        });

        // Enrich with user data
        const enrichedReviews = result.reviews.map(r => {
            // Public endpoint: no contact details or addresses
            r.userData = r.isAnonymous ? null : publicUser(getUserById(r.user));
            if (r.isAnonymous) {
                delete r.user;
                delete r.booking; // the technician knows whose booking it was
            }
            return r;
        });

        res.status(200).json({
            reviews: enrichedReviews,
            totalPages: result.totalPages,
            currentPage: result.currentPage,
            total: result.total
        });
    } catch (error) {
        console.error("Get Technician Reviews Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Technician respond to review
export const respondToReview = async (req, res) => {
    try {
        const { reviewId } = req.params;
        const { comment } = req.body;

        const existing = getReviewById(reviewId);
        if (!existing) {
            return res.status(404).json({ message: "Review not found" });
        }

        const tech = getTechnicianByUserId(req.user.id);
        if (!tech || existing.technician !== tech.id) {
            return res.status(403).json({ message: 'Not authorized to respond to this review' });
        }

        const review = updateReview(reviewId, {
            technicianResponse_comment: comment,
            technicianResponse_respondedAt: new Date().toISOString()
        });

        if (!review) {
            return res.status(404).json({ message: "Review not found" });
        }

        if (review.isAnonymous) {
            delete review.user;
            delete review.booking;
        }

        res.status(200).json({
            message: "Response added successfully",
            review
        });
    } catch (error) {
        console.error("Respond to Review Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};
