-- Append the global developer role without changing the existing ENUM ordinals.
ALTER TABLE ar_user MODIFY COLUMN role enum('user','manager','adminer','root','developer') NOT NULL DEFAULT 'user';
