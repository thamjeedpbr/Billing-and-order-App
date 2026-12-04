-- UPI is an Indian payment rail: companies outside India were seeded with a "UPI" method anyway, so it showed on
-- their bills and payment sheets. Switch the seeded one off there (kept, not deleted: old payments still point at it;
-- a company can switch it back on in Settings › Payment methods).
UPDATE payment_methods pm
   SET is_active = false
  FROM businesses b
  JOIN countries c ON c.id = b.country_id
 WHERE pm.business_id = b.id
   AND pm.code = 'upi'
   AND pm.is_system
   AND pm.is_active
   AND c.code <> 'IN';
