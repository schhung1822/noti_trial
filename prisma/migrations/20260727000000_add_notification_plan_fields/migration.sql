-- Thông báo GÓI CƯỚC: gói liên quan + mốc hết hạn của kỳ.
-- expiresAt vừa để hiển thị, vừa làm khóa chống trùng khi cron quét lặp lại.
-- Kiểu TEXT cho planId để khớp với các cột chuỗi nullable sẵn có của bảng (articleId, note...).
ALTER TABLE `Notification` ADD COLUMN `planId` TEXT NULL;
ALTER TABLE `Notification` ADD COLUMN `expiresAt` DATETIME(3) NULL;
