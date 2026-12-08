// @vitest-environment jsdom
import { describe,it,expect } from 'vitest';
import { render,screen } from '@testing-library/react';
import Login from './Login';
import { AuthProvider } from '../context/Auth';
import { BrowserRouter } from 'react-router-dom';
describe('Login page',()=>{it('renders an accessible sign in form',()=>{Object.defineProperty(window,'localStorage',{value:{getItem:()=>null,setItem:()=>{},removeItem:()=>{}},configurable:true});render(<BrowserRouter><AuthProvider><Login/></AuthProvider></BrowserRouter>);expect(screen.getByRole('heading',{name:/welcome back/i})).toBeTruthy();expect(screen.getByLabelText(/email address/i)).toBeTruthy();expect(screen.getByRole('button',{name:/sign in/i})).toBeTruthy()})});
