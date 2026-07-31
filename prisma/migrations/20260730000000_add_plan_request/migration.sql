-- Yêu cầu ĐĂNG KÝ GÓI (form gói Liên hệ ở /billing). Chưa có thanh toán → tách khỏi bảng Order.
-- notifiedAt/notifyError ghi kết quả đẩy webhook thông báo cho đội sales.
CREATE TABLE `PlanRequest` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `userEmail` VARCHAR(191) NOT NULL,
    `plan` VARCHAR(191) NOT NULL,
    `months` INTEGER NOT NULL,
    `priceVnd` INTEGER NOT NULL,
    `contactName` VARCHAR(191) NOT NULL,
    `contactEmail` VARCHAR(191) NOT NULL,
    `phone` VARCHAR(191) NOT NULL,
    `company` VARCHAR(191) NULL,
    `website` VARCHAR(191) NULL,
    `note` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'new',
    `utm` JSON NULL,
    `locale` VARCHAR(191) NULL,
    `notifiedAt` DATETIME(3) NULL,
    `notifyError` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PlanRequest_userId_idx`(`userId`),
    INDEX `PlanRequest_status_idx`(`status`),
    INDEX `PlanRequest_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
