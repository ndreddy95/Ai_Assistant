"use client";

import { useState, useEffect } from 'react';
import './tasks.css';

export default function TaskManager() {
    const [tasks, setTasks] = useState([]);
    const [newTaskTitle, setNewTaskTitle] = useState('');
    const [loading, setLoading] = useState(false);

    const fetchTasks = async () => {
        try {
            const res = await fetch('http://localhost:3001/api/tasks');
            const data = await res.json();
            setTasks(data);
        } catch (error) {
            console.error("Failed to fetch tasks", error);
        }
    };

    useEffect(() => {
        fetchTasks();
    }, []);

    const handleAddTask = async (e) => {
        e.preventDefault();
        if (!newTaskTitle.trim()) return;

        try {
            setLoading(true);
            const res = await fetch('http://localhost:3001/api/tasks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: newTaskTitle })
            });
            if (res.ok) {
                setNewTaskTitle('');
                await fetchTasks();
            }
        } catch (error) {
            console.error("Failed to add task", error);
        } finally {
            setLoading(false);
        }
    };

    const handleToggleTask = async (id, currentStatus) => {
        try {
            const res = await fetch(`http://localhost:3001/api/tasks/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ completed: !currentStatus })
            });
            if (res.ok) await fetchTasks();
        } catch (error) {
            console.error("Failed to toggle task", error);
        }
    };

    const handleDeleteTask = async (id) => {
        if (!confirm("Are you sure you want to delete this task?")) return;
        try {
            const res = await fetch(`http://localhost:3001/api/tasks/${id}`, {
                method: 'DELETE'
            });
            if (res.ok) await fetchTasks();
        } catch (error) {
            console.error("Failed to delete task", error);
        }
    };

    return (
        <div className="tasks-container">
            <div className="tasks-header">
                <a href="/" className="back-btn">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="15 18 9 12 15 6"></polyline>
                    </svg>
                    Back to Chat
                </a>
                <h1>Task Manager</h1>
                <div style={{ width: '100px' }}></div> {/* Spacer */}
            </div>

            <form onSubmit={handleAddTask} className="add-task-form">
                <input
                    type="text"
                    placeholder="What's on your mind?"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    disabled={loading}
                    autoFocus
                />
                <button type="submit" disabled={loading || !newTaskTitle.trim()}>
                    {loading ? "Adding..." : "Add Task"}
                </button>
            </form>

            <div className="task-list">
                {tasks.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '40px', color: '#8e8ea0' }}>
                        <p>Empty</p>
                    </div>
                ) : (
                    tasks.map(task => (
                        <div key={task.id} className={`task-card ${task.completed ? 'completed' : ''}`}>
                            <div className="task-info">
                                <span className="task-title">{task.title}</span>
                                <span className="task-meta">
                                    Created on {new Date(task.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                                </span>
                            </div>
                            <div className="task-actions">
                                <button
                                    className="action-btn"
                                    onClick={() => handleToggleTask(task.id, task.completed)}
                                    title={task.completed ? "Mark as active" : "Mark as completed"}
                                >
                                    {task.completed ? (
                                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#10a37f" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>
                                    ) : (
                                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#8e8ea0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle></svg>
                                    )}
                                </button>
                                <button
                                    className="action-btn delete"
                                    onClick={() => handleDeleteTask(task.id)}
                                    title="Delete task"
                                >
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="3 6 5 6 21 6"></polyline>
                                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                                        <line x1="10" y1="11" x2="10" y2="17"></line>
                                        <line x1="14" y1="11" x2="14" y2="17"></line>
                                    </svg>
                                </button>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}
