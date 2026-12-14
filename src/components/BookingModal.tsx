import React, { useState } from 'react';
import { Car, Hotel, Plane, X } from 'lucide-react';
import { localTodayYmd, type Booking, type BookingDetails, type BookingType } from '../types/models';

interface BookingModalProps {
  existing?: Booking;
  defaultDate?: string;
  onClose: () => void;
  onSave: (data: {
    type: BookingType;
    vendor: string;
    confirmationCode: string;
    startAt: string;
    endAt: string;
    estimatedCost?: number;
    notes?: string;
    details: BookingDetails;
    changeSummary: string;
  }) => Promise<void>;
}

function toLocalInput(iso?: string, fallbackDate?: string, defaultTime = '09:00'): string {
  if (!iso) {
    const day = fallbackDate || localTodayYmd();
    return `${day}T${defaultTime}`;
  }
  return iso.slice(0, 16);
}

export const BookingModal: React.FC<BookingModalProps> = ({
  existing,
  defaultDate,
  onClose,
  onSave,
}) => {
  const [type, setType] = useState<BookingType>(existing?.type ?? 'flight');
  const [vendor, setVendor] = useState(existing?.vendor ?? '');
  const [confirmationCode, setConfirmationCode] = useState(existing?.confirmationCode ?? '');
  const initialStartInput = toLocalInput(existing?.startAt, defaultDate, '08:00');
  const initialEndInput = toLocalInput(existing?.endAt, defaultDate, '11:00');
  const [startAt, setStartAt] = useState(initialStartInput);
  const [endAt, setEndAt] = useState(initialEndInput);
  const [costStr, setCostStr] = useState(
    existing?.estimatedCost !== undefined ? String(existing.estimatedCost) : '',
  );
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [changeSummary, setChangeSummary] = useState('');

  // Flight fields
  const [flightNumber, setFlightNumber] = useState(
    existing?.details.type === 'flight' ? existing.details.flightNumber : '',
  );
  const [origin, setOrigin] = useState(
    existing?.details.type === 'flight' ? existing.details.origin : '',
  );
  const [destination, setDestination] = useState(
    existing?.details.type === 'flight' ? existing.details.destination : '',
  );
  const [seat, setSeat] = useState(
    existing?.details.type === 'flight' ? (existing.details.seat ?? '') : '',
  );

  // Hotel fields
  const [propertyName, setPropertyName] = useState(
    existing?.details.type === 'hotel' ? existing.details.propertyName : '',
  );
  const [address, setAddress] = useState(
    existing?.details.type === 'hotel' ? (existing.details.address ?? '') : '',
  );
  const [roomType, setRoomType] = useState(
    existing?.details.type === 'hotel' ? (existing.details.roomType ?? '') : '',
  );

  // Car fields
  const [pickupLocation, setPickupLocation] = useState(
    existing?.details.type === 'car' ? existing.details.pickupLocation : '',
  );
  const [dropoffLocation, setDropoffLocation] = useState(
    existing?.details.type === 'car' ? (existing.details.dropoffLocation ?? '') : '',
  );
  const [vehicleClass, setVehicleClass] = useState(
    existing?.details.type === 'car' ? (existing.details.vehicleClass ?? '') : '',
  );

  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedCost = costStr.trim() ? Number.parseFloat(costStr) : undefined;
      const cleanVendor = vendor.trim() || propertyName.trim() || 'Travel Vendor';
      // Start from the existing details of the same type so fields this form does not show
      // (cabin, ticketNumber, cancellationDeadline, nights) survive an edit.
      const prev = existing && existing.details.type === type ? existing.details : undefined;
      let details: BookingDetails;
      if (type === 'flight') {
        const base = prev?.type === 'flight' ? prev : undefined;
        details = {
          ...base,
          type: 'flight',
          airline: cleanVendor,
          flightNumber: flightNumber.trim(),
          origin: origin.trim().toUpperCase(),
          destination: destination.trim().toUpperCase(),
          seat: seat.trim() || undefined,
        };
      } else if (type === 'hotel') {
        const base = prev?.type === 'hotel' ? prev : undefined;
        details = {
          ...base,
          type: 'hotel',
          propertyName: propertyName.trim() || cleanVendor,
          address: address.trim() || undefined,
          roomType: roomType.trim() || undefined,
        };
      } else {
        const base = prev?.type === 'car' ? prev : undefined;
        details = {
          ...base,
          type: 'car',
          agency: cleanVendor,
          pickupLocation: pickupLocation.trim(),
          dropoffLocation: dropoffLocation.trim() || undefined,
          vehicleClass: vehicleClass.trim() || undefined,
        };
      }

      // Keep the stored ISO value (with its timezone offset) when the user did not touch the input.
      const finalStartAt =
        existing && startAt === initialStartInput ? existing.startAt : startAt;
      const finalEndAt = existing && endAt === initialEndInput ? existing.endAt : endAt;

      await onSave({
        type,
        vendor: cleanVendor,
        confirmationCode: confirmationCode.trim().toUpperCase(),
        startAt: finalStartAt,
        endAt: finalEndAt,
        estimatedCost: parsedCost !== undefined && Number.isFinite(parsedCost) ? parsedCost : undefined,
        notes: notes.trim() || undefined,
        details,
        changeSummary: changeSummary.trim() || (existing ? 'Manual itinerary update' : 'Added manually'),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">
            {existing ? 'Edit Booking (Tracks Revision)' : 'Add Booking'}
          </h2>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!existing && (
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['flight', 'Flight', Plane],
                  ['hotel', 'Hotel', Hotel],
                  ['car', 'Rental Car', Car],
                ] as const
              ).map(([val, label, Icon]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setType(val)}
                  className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition ${
                    type === val
                      ? 'border-sky-500 bg-sky-500/15 text-sky-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                {type === 'flight' ? 'Airline' : type === 'hotel' ? 'Hotel Brand / Name' : 'Rental Agency'}
              </label>
              <input
                required
                value={vendor}
                onChange={(e) => setVendor(e.target.value)}
                placeholder={type === 'flight' ? 'Delta Air Lines' : type === 'hotel' ? 'Hilton Garden Inn' : 'National'}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Confirmation # / PNR
              </label>
              <input
                required
                value={confirmationCode}
                onChange={(e) => setConfirmationCode(e.target.value.toUpperCase())}
                placeholder="DL84K2"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm uppercase text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                {type === 'flight' ? 'Departure' : type === 'hotel' ? 'Check-in' : 'Pickup'}
              </label>
              <input
                required
                type="datetime-local"
                value={startAt}
                onChange={(e) => setStartAt(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                {type === 'flight' ? 'Arrival' : type === 'hotel' ? 'Check-out' : 'Drop-off'}
              </label>
              <input
                required
                type="datetime-local"
                value={endAt}
                onChange={(e) => setEndAt(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          {type === 'flight' && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="col-span-2 sm:col-span-1">
                <label className="mb-1 block text-xs font-medium text-slate-400">Flight #</label>
                <input
                  value={flightNumber}
                  onChange={(e) => setFlightNumber(e.target.value)}
                  placeholder="DL 1428"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">From</label>
                <input
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value.toUpperCase())}
                  placeholder="DEN"
                  maxLength={4}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm uppercase text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">To</label>
                <input
                  value={destination}
                  onChange={(e) => setDestination(e.target.value.toUpperCase())}
                  placeholder="MAF"
                  maxLength={4}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm uppercase text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">Seat</label>
                <input
                  value={seat}
                  onChange={(e) => setSeat(e.target.value)}
                  placeholder="11C"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          {type === 'hotel' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">Property Name</label>
                <input
                  value={propertyName}
                  onChange={(e) => setPropertyName(e.target.value)}
                  placeholder="Hilton Garden Inn Midland"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-400">Address</label>
                  <input
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="1301 N Loop 250 W"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-400">Room Type</label>
                  <input
                    value={roomType}
                    onChange={(e) => setRoomType(e.target.value)}
                    placeholder="1 King Standard"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {type === 'car' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">Pickup Location</label>
                <input
                  value={pickupLocation}
                  onChange={(e) => setPickupLocation(e.target.value)}
                  placeholder="Midland Airport (MAF)"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-400">Vehicle Class</label>
                <input
                  value={vehicleClass}
                  onChange={(e) => setVehicleClass(e.target.value)}
                  placeholder="Midsize SUV"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-400">
                  Drop-off Location (optional)
                </label>
                <input
                  value={dropoffLocation}
                  onChange={(e) => setDropoffLocation(e.target.value)}
                  placeholder="Same as pickup"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Total Cost (USD)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={costStr}
                onChange={(e) => setCostStr(e.target.value)}
                placeholder="482.50"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">Notes</label>
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional booking notes"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
          </div>

          {existing && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">
                Reason for Change (recorded in revision history)
              </label>
              <input
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                placeholder="e.g., Shifted flight to afternoon due to site inspection"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? 'Saving…' : existing ? 'Save Update' : 'Add Booking'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
