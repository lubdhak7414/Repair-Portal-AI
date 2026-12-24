import { createPayment as createPaymentModel, getPaymentById, getPaymentByBooking as getPaymentByBookingModel, updatePayment } from "../models/payment.model.js";
import { getBidsByBooking } from "../models/bid.model.js";
import { getBookingById } from "../models/booking.model.js";
import { getInvoiceByBooking, updateInvoice } from "../models/invoice.model.js";
import { getUserById } from "../models/user.model.js";
import { getTechnicianById } from "../models/technician.model.js";

// Create payment
export const createPayment = async (req, res) => {
    try {
        const { booking, amount, paymentMethod } = req.body;

        // Verify booking exists and is completed
        const existingBooking = getBookingById(booking);
        if (!existingBooking || existingBooking.status !== 'completed') {
            return res.status(400).json({
                message: "Booking not found or not completed"
            });
        }
        if (existingBooking.user !== req.user.id) {
            return res.status(403).json({ message: 'Not authorized to pay for this booking' });
        }
        if (!existingBooking.technician) {
            return res.status(400).json({ message: 'Booking has no assigned technician' });
        }

        const existingPayment = getPaymentByBookingModel(booking);
        if (existingPayment) {
            return res.status(400).json({ message: 'A payment already exists for this booking' });
        }

        // Use the server-side price when there is one
        const acceptedBid = getBidsByBooking(booking, { status: 'accepted' })[0];
        const price = existingBooking.finalCost ?? acceptedBid?.bidAmount;
        // Never let the customer choose what to pay
        if (price == null) {
            return res.status(400).json({ message: 'No price has been set for this booking yet' });
        }
        if (amount !== price) {
            return res.status(400).json({ message: `Amount must be ${price}` });
        }

        // Payer and payee come from the booking, not the request body
        const user = existingBooking.user;
        const technician = existingBooking.technician;

        const feePercent = parseFloat(process.env.PLATFORM_FEE_PERCENT);
        const platformFeeRate = Number.isFinite(feePercent) ? feePercent / 100 : 0.05;
        const platformFee = amount * platformFeeRate;
        const technicianAmount = amount - platformFee;

        const payment = createPaymentModel({
            booking,
            user,
            technician,
            amount,
            paymentMethod,
            platformFee,
            technicianAmount
        });

        res.status(201).json({
            message: "Payment initiated successfully",
            payment
        });
    } catch (error) {
        console.error("Create Payment Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Process payment (mock gateway integration)
export const processPayment = async (req, res) => {
    try {
        const { paymentId } = req.params;
        const { transactionId, gatewayResponse } = req.body;

        const current = getPaymentById(paymentId);
        if (!current) {
            return res.status(404).json({ message: "Payment not found" });
        }
        if (!['pending', 'processing'].includes(current.status)) {
            return res.status(400).json({ message: `Payment is already ${current.status}` });
        }

        const payment = updatePayment(paymentId, {
            status: 'completed',
            transactionId,
            gatewayResponse,
            paidAt: new Date().toISOString()
        });

        const invoice = getInvoiceByBooking(payment.booking);
        if (invoice) updateInvoice(invoice.id, { status: 'paid' });

        res.status(200).json({
            message: "Payment processed successfully",
            payment
        });
    } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
            return res.status(409).json({ message: 'This transaction id is already used' });
        }
        console.error("Process Payment Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};

// Get payment by booking
export const getPaymentByBooking = async (req, res) => {
    try {
        const { bookingId } = req.params;

        const payment = getPaymentByBookingModel(bookingId);

        if (!payment) {
            return res.status(404).json({ message: "Payment not found" });
        }

        // Owner check
        if (req.user.role !== 'admin' && payment.user !== req.user.id) {
            return res.status(403).json({ message: 'Not authorized to view this payment' });
        }

        // Enrich with related data
        payment.userData = getUserById(payment.user);
        payment.technicianData = getTechnicianById(payment.technician);
        payment.bookingData = getBookingById(payment.booking);

        res.status(200).json(payment);
    } catch (error) {
        console.error("Get Payment Error:", error);
        res.status(500).json({ message: "Server Error" });
    }
};
