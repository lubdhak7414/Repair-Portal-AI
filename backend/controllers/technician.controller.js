import { createTechnician as createTechnicianModel, getTechnicianById as getTechnicianByIdModel, getTechnicianByUserId, getAllTechnicians as getAllTechniciansModel, searchTechnicians as searchTechniciansModel, updateTechnician, deleteTechnician as deleteTechnicianModel, addTechnicianService, addTechnicianAvailability, addTechnicianServiceArea, addTechnicianCertification, clearTechnicianServices, clearTechnicianAvailability, clearTechnicianServiceAreas, clearTechnicianCertifications, technicianHasService, getServiceIdsMatching, runInTransaction } from "../models/technician.model.js";
import { getUserById, publicUser, searchUsersByName } from "../models/user.model.js";
import { getBookingsForTechnician } from "../models/booking.model.js";
import { getServiceById } from "../models/service.model.js";
import { positiveInt, text } from "../utils.js";

// Create technician profile
export const createTechnician = async (req, res) => {
    try {
        const {
            user,
            services,
            experience,
            hourlyRate,
            availability,
            serviceArea,
            certifications
        } = req.body;

        // Check if user exists and is a technician
        const existingUser = getUserById(user);
        if (!existingUser || existingUser.role !== 'technician') {
            return res.status(400).json({
                message: "Invalid user or user is not a technician"
            });
        }

        const technician = createTechnicianModel({
            userId: user,
            experience,
            hourlyRate
        });

        // Add services
        if (services && Array.isArray(services)) {
            for (const svcId of services) {
                addTechnicianService(technician.id, svcId);
            }
        }

        // Add availability
        if (availability && typeof availability === 'object') {
            for (const [day, info] of Object.entries(availability)) {
                if (info) {
                    addTechnicianAvailability(technician.id, day, info.start, info.end, info.available);
                }
            }
        }

        // Add service areas
        if (serviceArea && Array.isArray(serviceArea)) {
            for (const area of serviceArea) {
                if (area.city) {
                    if (area.areas && Array.isArray(area.areas)) {
                        for (const a of area.areas) {
                            addTechnicianServiceArea(technician.id, area.city, a);
                        }
                    } else {
                        addTechnicianServiceArea(technician.id, area.city, '');
                    }
                }
            }
        }

        // Add certifications
        if (certifications && Array.isArray(certifications)) {
            for (const cert of certifications) {
                addTechnicianCertification(technician.id, cert);
            }
        }

        // Re-fetch to get all related data
        const fullTechnician = getTechnicianByIdModel(technician.id);

        res.status(201).json({
            message: "Technician profile created successfully",
            technician: fullTechnician
        });
    } catch (error) {
        console.error("Create Technician Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Search technicians
export const searchTechnicians = async (req, res) => {
    try {
        const {
            service,
            location,
            minRating,
            maxRate,
            availability,
            page,
            limit
        } = req.query;

        const result = searchTechniciansModel({
            service: text(service),
            city: text(location),
            minRating: text(minRating),
            maxRate: text(maxRate),
            page: positiveInt(page, 1, 1e6),
            limit: positiveInt(limit, 10, 100)
        });

        // Enrich technicians with user data
        const enrichedTechnicians = result.technicians.map(tech => {
            tech.userData = publicUser(getUserById(tech.user));
            return tech;
        });

        res.status(200).json({
            technicians: enrichedTechnicians,
            totalPages: result.totalPages,
            currentPage: result.currentPage,
            total: result.total
        });
    } catch (error) {
        console.error("Search Technicians Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Get technician by ID
export const getTechnicianById = async (req, res) => {
    try {
        const technician = getTechnicianByIdModel(req.params.id);

        if (!technician) {
            return res.status(404).json({ message: "Technician not found" });
        }

        // Enrich with user data
        technician.userData = publicUser(getUserById(technician.user));

        res.status(200).json(technician);
    } catch (error) {
        console.error("Get Technician Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Get technician dashboard data
export const getTechnicianDashboard = async (req, res) => {
    try {
        const { technicianId } = req.params;

        const technician = getTechnicianByIdModel(technicianId);

        if (!technician) {
            return res.status(404).json({ message: "Technician not found" });
        }

        if (technician.user !== req.user.id) {
            return res.status(403).json({ message: 'Not authorized to view this dashboard' });
        }

        technician.userData = getUserById(technician.user);

        // Get pending bookings for this technician
        const pendingBookings = getBookingsForTechnician(technicianId, 'pending');

        // Enrich pending bookings with user and service data
        const enrichedPendingBookings = pendingBookings.map(b => {
            b.userData = getUserById(b.user);
            b.serviceData = getServiceById(b.service);
            return b;
        });

        const dashboard = {
            technician,
            pendingBookings: enrichedPendingBookings,
            totalJobs: technician.totalJobs,
            rating: technician.rating,
            isAvailable: technician.isAvailable
        };

        res.status(200).json(dashboard);
    } catch (error) {
        console.error("Get Technician Dashboard Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Accept/Reject booking
export const updateBookingStatus = async (req, res) => {
    try {
        const { bookingId } = req.params;
        const { status } = req.body;

        if (!['accepted', 'rejected'].includes(status)) {
            return res.status(400).json({ message: "Invalid status" });
        }

        const { getBookingById: getBooking, updateBooking, declineBooking } = await import("../models/booking.model.js");
        const booking = getBooking(bookingId);

        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }

        // Identity comes from the token, never from the request body
        const technician = getTechnicianByUserId(req.user.id);
        const assignedToMe = technician && booking.technician === technician.id;
        const open = technician && !booking.technician && technicianHasService(technician.id, booking.service);
        if (!assignedToMe && !open) {
            return res.status(403).json({ message: "Not authorized for this booking" });
        }
        if (booking.status !== 'pending') {
            return res.status(400).json({ message: "Booking is no longer pending" });
        }

        // "rejected" is not a stored status: declining a direct request cancels it,
        // declining an open request leaves it for other technicians.
        const changes = status === 'accepted'
            ? { status: 'accepted', technician: technician.id }
            : assignedToMe ? { status: 'cancelled', cancelledAt: new Date().toISOString() } : {};
        if (status === 'rejected' && !assignedToMe) declineBooking(booking.id, technician.id);
        const updatedBooking = updateBooking(bookingId, changes);

        // Enrich response
        const customer = getUserById(updatedBooking.user);
        updatedBooking.userData = updatedBooking.technician === technician.id ? customer : publicUser(customer);
        updatedBooking.serviceData = getServiceById(updatedBooking.service);

        res.status(200).json({
            message: `Booking ${status} successfully`,
            booking: updatedBooking
        });
    } catch (error) {
        console.error("Update Booking Status Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Get all technicians with enriched user data (from TechnicianRoutes.js)
export const getAllTechniciansListing = async (req, res) => {
    try {
        const technicians = getAllTechniciansModel();

        // Enrich with user data
        const enrichedTechnicians = technicians.map(tech => {
            tech.userData = publicUser(getUserById(tech.user));
            return tech;
        });

        res.json(enrichedTechnicians);
    } catch (error) {
        console.error('Error fetching technicians:', error);
        res.status(500).json({ message: 'Server error' });
    }
};

// Delete technician (from TechnicianRoutes.js)
export const deleteTechnicianById = async (req, res) => {
    try {
        const { id } = req.params;

        if (!/^\d+$/.test(id)) {
            return res.status(400).json({ message: 'Invalid technician ID format' });
        }

        const result = deleteTechnicianModel(id);

        if (result.changes === 0) {
            return res.status(404).json({ message: 'Technician not found' });
        }

        res.json({ message: 'Technician deleted successfully' });
    } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
            return res.status(409).json({ message: 'This technician has bookings on record. Deactivate the user account instead.' });
        }
        console.error('Error deleting technician:', error);
        res.status(500).json({
            message: 'Server error while deleting technician',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
};

// Search technicians by POST body (from TechnicianRoutes.js)
export const searchTechniciansByPost = async (req, res) => {
    try {
        const { name, services, minRating, city, area, experience } = req.body;

        // The filter may be a service id, a service name or a category
        let serviceId = null;
        if (services) {
            if (/^\d+$/.test(services)) {
                serviceId = Number(services);
            } else {
                serviceId = getServiceIdsMatching(services);
                if (serviceId.length === 0) return res.json([]);
            }
        }

        // Use searchTechnicians for filtering
        const result = searchTechniciansModel({
            service: serviceId,
            city,
            area,
            minRating,
            minExperience: experience,
            page: 1,
            limit: 1000
        });

        let technicians = result.technicians;

        // Enrich with user data
        technicians = technicians.map(tech => {
            tech.userData = publicUser(getUserById(tech.user));
            return tech;
        });

        // Apply name filter (search by user name)
        if (name) {
            const needle = name.toLowerCase();
            technicians = technicians.filter(tech =>
                tech.userData && tech.userData.name.toLowerCase().includes(needle)
            );
        }

        res.json(technicians);
    } catch (error) {
        console.error('Search error:', error);
        res.status(500).json({ message: 'Server error' });
    }
};

// Create or update technician profile (from TechnicianRoutes.js - more complete version)
export const createOrUpdateTechnician = async (req, res) => {
    try {
        const {
            userId,
            services,
            experience,
            hourlyRate,
            availability,
            serviceArea,
            certifications
        } = req.body;

        // Validate required fields
        if (!userId || !services || experience === undefined || experience === null || experience === '' || !hourlyRate) {
            return res.status(400).json({ message: 'Missing required fields' });
        }

        if (req.user.role !== 'admin' && String(userId) !== String(req.user.id)) {
            return res.status(403).json({ message: 'You can only edit your own technician profile' });
        }

        // Check if user exists and is a technician
        const user = getUserById(userId);
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }
        if (user.role !== 'technician') {
            return res.status(400).json({ message: 'User is not a technician' });
        }

        if (!Array.isArray(services) || services.some((id) => !getServiceById(id))) {
            return res.status(400).json({ message: 'Unknown service' });
        }

        // Check if technician profile already exists
        let technician = getTechnicianByUserId(userId);

        // All or nothing, so a bad entry cannot wipe the existing profile
        runInTransaction(() => {
            if (technician) {
                // Update existing technician
                updateTechnician(technician.id, { experience, hourlyRate });

                // Replace services
                clearTechnicianServices(technician.id);
                if (services && Array.isArray(services)) {
                    for (const svcId of services) {
                        addTechnicianService(technician.id, svcId);
                    }
                }

                // Replace availability
                if (availability && typeof availability === 'object') {
                    clearTechnicianAvailability(technician.id);
                    for (const [day, info] of Object.entries(availability)) {
                        if (info) {
                            addTechnicianAvailability(technician.id, day, info.start, info.end, info.available);
                        }
                    }
                }

                // Replace service areas
                if (serviceArea && Array.isArray(serviceArea)) {
                    clearTechnicianServiceAreas(technician.id);
                    for (const areaObj of serviceArea) {
                        if (areaObj.city) {
                            if (areaObj.areas && Array.isArray(areaObj.areas)) {
                                for (const a of areaObj.areas) {
                                    addTechnicianServiceArea(technician.id, areaObj.city, a);
                                }
                            } else {
                                addTechnicianServiceArea(technician.id, areaObj.city, '');
                            }
                        }
                    }
                }

                // Replace certifications
                if (certifications && Array.isArray(certifications)) {
                    clearTechnicianCertifications(technician.id);
                    for (const cert of certifications) {
                        addTechnicianCertification(technician.id, cert);
                    }
                }

                // Re-fetch full technician data
                technician = getTechnicianByUserId(userId);
            } else {
                // Create new technician
                technician = createTechnicianModel({ userId, experience, hourlyRate });

                // Add services
                if (services && Array.isArray(services)) {
                    for (const svcId of services) {
                        addTechnicianService(technician.id, svcId);
                    }
                }

                // Add availability
                if (availability && typeof availability === 'object') {
                    for (const [day, info] of Object.entries(availability)) {
                        if (info) {
                            addTechnicianAvailability(technician.id, day, info.start, info.end, info.available);
                        }
                    }
                }

                // Add service areas
                if (serviceArea && Array.isArray(serviceArea)) {
                    for (const areaObj of serviceArea) {
                        if (areaObj.city) {
                            if (areaObj.areas && Array.isArray(areaObj.areas)) {
                                for (const a of areaObj.areas) {
                                    addTechnicianServiceArea(technician.id, areaObj.city, a);
                                }
                            } else {
                                addTechnicianServiceArea(technician.id, areaObj.city, '');
                            }
                        }
                    }
                }

                // Add certifications
                if (certifications && Array.isArray(certifications)) {
                    for (const cert of certifications) {
                        addTechnicianCertification(technician.id, cert);
                    }
                }

                // Re-fetch to get all related data
                technician = getTechnicianByUserId(userId);
            }
        });

        res.status(201).json(technician);
    } catch (error) {
        console.error('Error saving technician profile:', error.message, error.stack);
        res.status(500).json({
            message: 'Server error',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
};
