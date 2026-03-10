import pool from './db.js';

async function fixDB() {
    try {
        console.log('Checking for email column...');
        const [columns] = await pool.query('SHOW COLUMNS FROM reminders LIKE "email"');

        if (columns.length === 0) {
            console.log('Email column missing. Adding it now...');
            await pool.query('ALTER TABLE reminders ADD COLUMN email VARCHAR(255) AFTER scheduled_time');
            console.log('Email column added successfully.');
        } else {
            console.log('Email column already exists.');
        }

        process.exit(0);
    } catch (error) {
        console.error('Failed to fix database:', error.message);
        process.exit(1);
    }
}

fixDB();
